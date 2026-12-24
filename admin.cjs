const {timingSafeEqual}=require('node:crypto')
module.exports=async function administration({vault,branding,notifications,billing,sql,one,redis,read,check,body,token,hash,secretDigest,audit,locked,backupHealth,enabled,ai,secure,folder}){
  await sql('ALTER TABLE cv_users ADD COLUMN IF NOT EXISTS access_policy jsonb')
  const reserved=(process.env.COMVAYU_ADMIN_USER||'').trim().toLowerCase()
  // This internal name cannot pass seller registration or seller login validation.
  const internal='!platform-admin'
  const password=process.env.COMVAYU_ADMIN_PASSWORD
  const dedicated=password!==undefined||!!await one('SELECT id FROM cv_users WHERE name=$1',internal)
  let root,adminSalt,adminDigest
  if(dedicated){
    if(!/^[a-z0-9._-]{3,48}$/.test(reserved)){
      console.warn('COMVAYU administrator disabled - check configured username format')
    }else if(!password||password.length<12||password.length>256||!password.trim()){
      console.warn('COMVAYU administrator disabled - password must contain 12 to 256 characters')
    }else{
      // Use a fresh in-memory verifier. The database contains no usable login secret.
      adminSalt=token()
      adminDigest=await secretDigest(password,adminSalt)
      const record=await one(`INSERT INTO cv_users(name,salt,digest,revision)
        VALUES($1,$2,$3,$4) ON CONFLICT(name) DO UPDATE
        SET session_version=cv_users.session_version+1 RETURNING id`,internal,token(),Buffer.from(token()),token())
      root=record.id
      console.log('COMVAYU administrator enabled - dedicated credentials')
    }
  }else{
    root=reserved&&(await one('SELECT id FROM cv_users WHERE name=$1',reserved))?.id
    console.log('COMVAYU administrator '+(root?'linked to existing account':'disabled - no matching configured account'))
  }
  const mfa=await require('./admin-factor.cjs')({sql,redis,vault,token,hash,check,locked})
  const required=secure||process.env.NODE_ENV==='production'||!process.env.NODE_TEST_CONTEXT||process.env.TEST_ADMIN_MFA==='1'
  const dashboard=read('admin.html')
  const staffDashboard=read('staff.html').replace('<link rel="stylesheet" href="/admin/style.css">','<style>'+dashboard.split('<style>')[1].split('</style>')[0]+'</style>')
  function signIn(base,title){
    const page=read('login.html').split('<button id="toggle">')[0].replace('Welcome back',title).replace('Sign in to your private listing workspace.','Enter your credentials. Sessions expire after 30 minutes.')
    const script='('+require('./admin-factor.cjs').client.toString()+')('+JSON.stringify(base)+')'
    return {login:page+'</main><script>'+script+'</script></html>',loginHash:hash(script.replaceAll('\r\n','\n')).toString('base64')}
  }
  const masterEntry=signIn('/super-admin','Super Admin sign-in'),staffEntry=signIn('/admin','Administrator sign-in')
  const defaults={registration:true,maintenance:false,polling:true,brand:'COMVAYU'}
  async function settings(){
    if(!root)return defaults
    const row=await one("SELECT access_policy->'platform' AS config FROM cv_users WHERE id=$1",root)
    return {...defaults,...row?.config}
  }
  const configured={Razorpay:billing.configured,Resend:notifications.configured,...enabled,Domains:true}
  if(root)await sql("UPDATE cv_users SET access_policy=coalesce(access_policy,'{}')||jsonb_build_object('services',$1::jsonb) WHERE id=$2 AND access_policy->'services' IS NULL",JSON.stringify(configured),root)
  async function services(q=sql){
    const flags=root?(await q("SELECT access_policy->'services' AS flags FROM cv_users WHERE id=$1",root)).rows[0]?.flags:configured
    const saved=new Set((await q('SELECT DISTINCT service FROM cv_seller_services')).rows.map(r=>r.service))
    return Object.fromEntries(Object.entries(configured).map(([name,platform])=>{
      const ready=platform||saved.has(name)
      return [name,{ready,active:ready&&flags?.[name]===true}]
    }))
  }
  async function service(name,q){return (await services(q))[name].active}
  async function setService(id,data){
    const {name,active}=data||{}
    check(typeof name==='string'&&Object.hasOwn(configured,name)&&typeof active==='boolean',400,'Choose a service and action.')
    check(!active||(await services())[name].ready,409,'Configure a seller or platform credentials before activation.')
    return locked(id,async(_,q)=>{
      const current=await services(q)
      if(current[name].active===active)return {ok:true}
      await q("UPDATE cv_users SET access_policy=jsonb_set(access_policy,ARRAY['services',$1::text],to_jsonb($2::boolean)) WHERE id=$3",name,active,id)
      if(!active&&name==='Resend')await q('UPDATE cv_notifications SET delivery=NULL WHERE delivery IS NOT NULL')
      await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',id,'External service · '+name+' · '+(active?'activated':'deactivated'))
      return {ok:true}
    })
  }
  function profile(u){
    const p=u.access_policy||{}
    return {id:u.id,name:u.id===root&&dedicated?reserved:u.name,role:u.id===root?'Super Admin':root&&p.staff?'Admin':root&&p.auditor?'Auditor':'Seller',manager:p.manager||'',createdBy:p.createdBy||'',blockChat:!!p.blockChat,blockImages:!!p.blockImages,review:p.review,requested:p.requested,pending:!!p.pending,archived:!!p.archived,expires:p.setup?.until,suspended:!!p.suspended,text:p.text??30,images:p.images??5,plan:p.plan||'Standard'}
  }
  const invitation=code=>'cv:signup:'+hash(code).toString('hex')
  async function authorizeSignup(name,code,invite){
    check(name!==reserved&&(await settings()).registration,403,'Registration unavailable.')
    if(invite&&timingSafeEqual(hash(invite),hash(code)))return
    const key=invitation(code)
    check(await redis.get(key)===name&&await redis.getDel(key)===name,403,'A valid workspace invitation is required.')
  }
  function setupCode(){
    const code=token().slice(0,32)
    return {code,setup:{digest:hash(code).toString('hex'),until:Date.now()+86400000}}
  }
  async function activate(input){
    const name=String(input?.name||'').trim().toLowerCase()
    const code=String(input?.invite||'').trim()
    const row=await one('SELECT id,access_policy FROM cv_users WHERE name=$1',name)
    const p=row?.access_policy
    check(row&&row.id!==root&&p?.pending&&!p.archived&&p.setup?.until>Date.now()&&timingSafeEqual(hash(code),Buffer.from(p.setup.digest,'hex')),403,'Invalid or expired setup code.')
    const salt=token()
    const digest=await secretDigest(input.password,salt)
    await locked(row.id,async(_,query)=>{
      const result=await query(`UPDATE cv_users SET salt=$1,digest=$2,session_version=session_version+1,
        access_policy=(access_policy-'pending'-'setup')||jsonb_build_object('suspended',true,'review','waiting','requested',now())
        WHERE id=$3 AND access_policy->'setup'->>'digest'=$4 AND access_policy->>'pending'='true'
        AND (access_policy->'setup'->>'until')::bigint>$5`,salt,digest,row.id,p.setup.digest,Date.now())
      check(result.rowCount,409,'Setup code changed. Request a new code.')
      await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',row.id,'Account setup completed')
    })
    return {waiting:true,panel:p.staff?'/admin':'/'}
  }
  async function accountPassword(password){
    check(typeof password==='string'&&password.length>=12&&password.length<=256&&password.trim(),400,'Use a password of 12–256 characters.')
    const salt=token()
    return {salt,digest:await secretDigest(password,salt)}
  }
  async function manage(data,id){
    const {action,target}=data||{}
    if(action==='create'){
      const name=String(data.name||'').trim().toLowerCase()
      check(/^[a-z0-9._-]{3,48}$/.test(name)&&name!==reserved&&['Admin','Seller'].includes(data.role),400,'Check username and role.')
      const direct=Object.hasOwn(data,'password')
      check(!direct||data.role==='Admin',400,'Direct password setup is for admins only.')
      const {code,setup}=direct?{}:setupCode()
      const {salt,digest}=direct?await accountPassword(data.password):{salt:token(),digest:Buffer.from(token())}
      const policy={createdBy:id,staff:data.role==='Admin',pending:!direct,suspended:true,review:direct?"waiting":undefined,requested:direct?new Date():undefined,setup}
      const result=await one(`WITH created AS (
        INSERT INTO cv_users(name,salt,digest,revision,access_policy) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT DO NOTHING RETURNING id)
        INSERT INTO cv_audit(owner,event) SELECT $6,$7 FROM created RETURNING id`,
        name,salt,digest,token(),JSON.stringify(policy),id,'Created '+data.role+' · '+name)
      check(result,409,'Username already registered, including removed accounts.')
      if(direct)await redis.del('cv:admin-attempts:cv_staff:'+name)
      return {code,name}
    }
    check(typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target)&&target!==root,403,'Protected account.')
    if(action==='setPassword'){
      const {salt,digest}=await accountPassword(data.password)
      const name=await locked(target,async(_,query)=>{
        const result=await query(`UPDATE cv_users SET salt=$1,digest=$2,session_version=session_version+1,
          access_policy=(access_policy-'pending'-'setup')||jsonb_build_object('suspended',true,'review','waiting','requested',now())
          WHERE id=$3 AND name<>$4 AND access_policy @> '{"pending":true,"staff":true}'::jsonb
          AND NOT coalesce((access_policy->>'archived')::boolean,false) RETURNING name`,salt,digest,target,internal)
        check(result.rowCount,409,'Only pending admin accounts can be activated this way. Refresh the directory.')
        const username=result.rows[0].name
        await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2),($3,$4)',id,'Completed admin setup · '+username,target,'Admin password set, awaiting approval')
        return username
      })
      await redis.del('cv:admin-attempts:cv_staff:'+name)
      return {name}
    }
    return locked(target,async(_,query)=>{
      const row=(await query('SELECT name,access_policy FROM cv_users WHERE id=$1',target)).rows[0]
      check(row&&row.name!==internal,404,'Account unavailable.')
      if(action==='monitor'){
        const events=(await query('SELECT event,occurred FROM cv_audit WHERE owner=$1 ORDER BY id DESC LIMIT 100',target)).rows
        return {events}
      }
      const p=row.access_policy||{}
      let result={ok:true}
      check(!p.review,409,'Use the approval queue for this account.')
      const ready=!p.pending&&!p.archived
      if(action==='reissue'&&p.pending&&!p.archived){
        const {code,setup}=setupCode()
        p.setup=setup
        result={code,name:row.name}
      }else if(action==='remove'&&!p.archived){
        p.archived=true
        p.suspended=true
        p.manager=''
        delete p.setup
        await query("UPDATE cv_users SET access_policy=access_policy-'manager'-'pausedBy' WHERE access_policy->>'manager'=$1",target)
      }else if(action==='restore'&&p.archived){
        delete p.archived
        p.suspended=true
      }else if(action==='activate'&&ready&&p.suspended){
        p.suspended=false
      }else if(action==='deactivate'&&ready&&!p.suspended){
        p.suspended=true
      }else if(action!=='revoke'||!ready)check(false,409,'Account status changed. Refresh before continuing.')
      if(action!=='revoke')delete p.pausedBy
      await query('UPDATE cv_users SET access_policy=$1,session_version=session_version+1 WHERE id=$2',JSON.stringify(p),target)
      await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2),($3,$4)',id,'Account '+row.name+' · '+action,target,'Account control · '+action)
      return result
    })
  }

  async function route(req,res,send){
    const master=req.url==='/super-admin'||req.url.startsWith('/super-admin/')
    const base=master?'/super-admin':'/admin'
    const {login,loginHash}=master?masterEntry:staffEntry
    const allowed=role=>master?role==='Super Admin':['Admin','Auditor'].includes(role)
    res.setHeader('Content-Security-Policy',"default-src 'none'; img-src data:; script-src 'self' 'sha256-"+loginHash+"'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    const endpoint=req.method+' /admin'+req.url.slice(base.length)
    const keyName=master?'cv_master':'cv_staff'
    const sid=req.headers.cookie?.split(/;\s*/).find(v=>v.startsWith(keyName+'='))?.slice(keyName.length+1)||''
    const session=v=>(required?'cv:verified:':'cv:')+keyName+':'+hash(v).toString('hex')
    const cookie=(key,age)=>res.setHeader('Set-Cookie',keyName+'='+key+'; Path='+base+'; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''))
    if(endpoint==='POST /admin/verify'){
      const {row,codes}=await mfa.finish(await body(req,1024),keyName,r=>allowed(profile(r).role)&&!profile(r).suspended&&!profile(r).review)
      return grantSession(row,codes)
    }
    if(endpoint==='POST /admin/login'){
      const input=await body(req,4096)
      const name=String(input?.name||'').trim().toLowerCase()
      check(/^[a-z0-9._-]{3,48}$/.test(name)&&typeof input.password==='string'&&input.password.length>=12&&input.password.length<=256,400,'Check your sign-in details.')
      const limit='cv:admin-attempts:'+keyName+':'+name
      const [attempts]=await redis.multi().incr(limit).expire(limit,600,'NX').exec()
      check(attempts<=6,429,'Too many attempts. Try again later.')
      const separate=master&&dedicated&&name===reserved
      const row=await one('SELECT id,salt,digest,session_version,access_policy,admin_factor FROM cv_users WHERE name=$1',separate?internal:name)
      if(separate&&row&&root){
        row.salt=adminSalt
        row.digest=adminDigest
      }
      const digest=await secretDigest(input.password,row?.salt||token())
      if(row?.access_policy?.review&&allowed(profile(row).role)&&timingSafeEqual(digest,row.digest))check(false,403,row.access_policy.review==='waiting'?'Please wait for authorization before signing in.':'Access was not approved. Contact your administrator.')
      if(!row||!timingSafeEqual(digest,row.digest)||!allowed(profile(row).role)||profile(row).suspended){
        if(row)await audit(row.id,'Admin sign-in denied')
        check(false,403,'Administrator access denied.')
      }
      if(required||row.admin_factor)return send(await mfa.begin(row,name,keyName))
      return grantSession(row)
    }
    async function grantSession(row,codes){
      const limit='cv:admin-attempts:'+keyName+':'+profile(row).name
      const key=token()
      await audit(row.id,'Admin signed in')
      await redis.multi().del(limit).del(session(sid)).set(session(key),row.id+':'+row.session_version,{EX:1800}).exec()
      cookie(key,1800)
      return send({ok:true,codes})
    }
    const [id,version]=(sid&&await redis.get(session(sid))||'').split(':')
    const user=id&&await one('SELECT id,name,access_policy FROM cv_users WHERE id=$1 AND session_version=$2',id,version)
    const me=user&&profile(user)
    const authorized=me&&!me.suspended&&allowed(me.role)
    if(endpoint==='GET /admin'||endpoint==='GET /admin/')return send(authorized?(master?dashboard:staffDashboard):login,'text/html; charset=utf-8')
    check(authorized,401,'Sign in to administration.')
    if(endpoint==='POST /admin/api/announce'){
      check(master||me.role==='Admin',403,'Action unavailable.')
      return send(await notifications.announce(me,master,root,req))
    }
    if(endpoint==='POST /admin/logout'){
      await redis.del(session(sid))
      cookie('',0)
      await audit(id,'Admin signed out')
      return send({ok:true})
    }
    if(endpoint==='GET /admin/app.js')return send(read(master?'admin.js':'staff.js'),'text/javascript; charset=utf-8')
    if(master&&id===root&&endpoint==='GET /admin/api/tokenizer'){
      const {rows}=await sql(`WITH latest AS (
        SELECT DISTINCT ON(owner) owner,plan,expires FROM cv_subscriptions ORDER BY owner,id DESC
      ), usage AS (
        SELECT owner,source,sum(input_tokens) AS inputs,sum(output_tokens) AS outputs,sum(total_tokens) AS tokens,
        count(*) FILTER(WHERE total_tokens IS NULL) AS missing,count(*) AS calls,
        count(*) FILTER(WHERE kind='AIImage') AS images,sum(paise) AS fees
        FROM cv_ai_usage WHERE created>=date_trunc('month',now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
        GROUP BY owner,source
      )
      SELECT u.id,u.name,u.access_policy,CASE WHEN l.expires>now() THEN l.plan ELSE 'Free' END AS plan,
        a.source,a.inputs,a.outputs,a.tokens,a.missing,a.calls,a.images,a.fees
      FROM cv_users u LEFT JOIN latest l ON l.owner=u.id
      JOIN (SELECT owner,source FROM usage UNION SELECT id,CASE WHEN access_policy->>'staff'='true' THEN 'admin' ELSE 'seller' END FROM cv_users) roles ON roles.owner=u.id
      LEFT JOIN usage a ON a.owner=u.id AND a.source=roles.source WHERE u.id<>$1 AND u.name<>$2 ORDER BY u.name`,root,internal)
      const names=new Map(rows.map(u=>[u.id,u.name]))
      names.set(root,'Super Admin')
      const keys=rows.flatMap(u=>['cv:ai:'+u.id+':text','cv:ai:'+u.id+':images'])
      const counts=keys.length?await redis.mGet(keys):[]
      const catalog=await billing.catalog(),plans=Object.keys(catalog)
      const items=rows.map((u,i)=>{
        const p=profile(u)
        const role=u.source==='admin'?'Admin':u.source==='seller'?'Seller':p.role
        const admin=role==='Admin'
        if(p.pending||p.review||p.archived||p.role==='Auditor')return null
        const cap=catalog[u.plan],limits=billing.aiLimits(cap,u.access_policy)
        const text=Number(counts[i*2]),images=Number(counts[i*2+1])
        const high=['text','images'].filter(k=>limits[k]>0&&(k==='text'?text:images)>=limits[k]*0.8)
        let advice=''
        const next=plans.find(n=>catalog[n].active!==false&&high.every(k=>catalog[n][k]>cap[k]))
        if(high.length&&!p.suspended&&role===p.role){
          advice=admin||!next||high.some(k=>u.access_policy?.[k]!=null&&u.access_policy[k]<=cap[k])?'Review limits':'Consider '+next
        }
        return {id:u.id,name:u.name,role,current:role===p.role,plan:u.plan,manager:names.get(p.createdBy)||'Direct',
          limits,text,images,advice,source:u.source,inputs:u.inputs,outputs:u.outputs,tokens:u.tokens,missing:u.missing,calls:u.calls,generated:u.images,fees:u.fees}
      }).filter(Boolean)
      return send({items})
    }
    if(!master){
      if(endpoint==='POST /admin/api/assistant'){
        check(me.role==='Admin'&&!(await settings()).maintenance,403,'Assistant unavailable.')
        const data=await body(req,12000)
        const policy=await billing.aiPolicy(id,user.access_policy)
        const result=await ai.assist(redis,{id,access_policy:policy.limits},{task:'adminChat',input:data?.input},check,null,true)
        await ai.record(sql,id,'AIText','Ollama',0,result,'admin')
        await audit(id,'AI request completed · admin assistant')
        return send(result)
      }
      if(endpoint==='GET /admin/api/recent-sellers'){
        check(me.role==='Admin',403,'Action unavailable.')
        const rows=await sql(`SELECT u.name,a.event,a.occurred FROM cv_users u
          JOIN cv_audit a ON a.owner=u.id
          WHERE u.id<>$2 AND u.name<>$3 AND u.access_policy->>'manager'=$1
          AND u.access_policy->>'createdBy'=$1
          AND NOT coalesce((u.access_policy->>'staff')::boolean,false)
          AND NOT coalesce((u.access_policy->>'auditor')::boolean,false)
          AND NOT coalesce((u.access_policy->>'archived')::boolean,false)
          ORDER BY a.id DESC LIMIT 6`,id,root,internal)
        return send({events:rows.rows})
      }
      if(endpoint==='POST /admin/api/seller-history'){
        const {target}=await body(req,1024)||{}
        check(me.role==='Admin'&&typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target)&&target!==root,403,'Action unavailable.')
        const rows=await sql(`SELECT a.event,a.occurred FROM cv_users u
          LEFT JOIN cv_audit a ON a.owner=u.id
          WHERE u.id=$1 AND u.access_policy->>'manager'=$2 AND u.access_policy->>'createdBy'=$2
          AND NOT coalesce((u.access_policy->>'staff')::boolean,false)
          AND NOT coalesce((u.access_policy->>'auditor')::boolean,false)
          AND NOT coalesce((u.access_policy->>'archived')::boolean,false)
          ORDER BY a.id DESC LIMIT 100`,target,id)
        check(rows.rows.length,403,'Action unavailable.')
        return send({events:rows.rows.filter(e=>e.event)})
      }
      if(endpoint==='GET /admin/api/overview'){
        const users=await sql(`SELECT u.id,u.name,coalesce((u.access_policy->>'suspended')::boolean,false) AS suspended,
          u.access_policy->>'review' AS review,u.access_policy->>'pausedBy'=$1 AS reversible,coalesce(u.access_policy->>'createdBy'=$1,false) AS own,
          max(a.occurred) FILTER (WHERE a.event='Signed in') AS "lastLogin",
          count(*) FILTER (WHERE a.event LIKE 'AI request completed%' AND a.occurred>=now()-interval '30 days')::int AS requests
          FROM cv_users u LEFT JOIN cv_audit a ON a.owner=u.id
          WHERE u.access_policy->>'manager'=$1 AND ($4::boolean OR u.access_policy->>'createdBy'=$1)
            AND NOT coalesce((u.access_policy->>'archived')::boolean,false) AND u.id<>$2 AND u.name<>$3
            AND NOT coalesce((u.access_policy->>'staff')::boolean,false)
            AND NOT coalesce((u.access_policy->>'auditor')::boolean,false)
          GROUP BY u.id ORDER BY u.name`,id,root,internal,me.role==='Auditor')
        const cfg=await settings()
        return send({name:me.name,writable:me.role==='Admin',canCreate:me.role==='Admin'&&cfg.registration&&!cfg.maintenance,users:users.rows})
      }
      if(endpoint==='POST /admin/api/sellers'){
        check(me.role==='Admin',403,'Action unavailable.')
        const config=await settings()
        check(config.registration&&!config.maintenance,403,'Seller registration is paused.')
        const input=await body(req,4096)
        const name=String(input?.name||'').trim().toLowerCase()
        check(/^[a-z0-9._-]{3,48}$/.test(name)&&name!==reserved&&Object.keys(input).every(k=>['name','password'].includes(k)),400,'Enter a valid seller username and password.')
        const {salt,digest}=await accountPassword(input.password)
        const seller=await locked(id,async(_,query)=>{
          const current=(await query('SELECT id,access_policy FROM cv_users WHERE id=$1 AND session_version=$2',id,version)).rows[0]
          check(current&&profile(current).role==='Admin'&&!profile(current).suspended,403,'Sign in again.')
          const policy={manager:id,createdBy:id,staff:false,auditor:false,suspended:true,review:"waiting",requested:new Date()}
          const created=(await query('INSERT INTO cv_users(name,salt,digest,revision,access_policy) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id,name',name,salt,digest,token(),JSON.stringify(policy))).rows[0]
          check(created,409,'Username unavailable. Choose a different seller ID.')
          await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2),($3,$4)',id,'Created seller · '+name,created.id,'Seller created by admin · '+me.name)
          return created
        })
        return send(seller)
      }

      check(me.role==='Admin'&&endpoint==='POST /admin/api/status',403,'Action unavailable.')
      const {target,suspended}=await body(req,1024)||{}
      check(typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target)&&target!==root&&target!==id&&typeof suspended==='boolean',403,'Action unavailable.')
      await locked(target,async(current,query)=>{
        const u=(await query('SELECT id,name,access_policy FROM cv_users WHERE id=$1',target)).rows[0]
        check(u&&u.name!==internal&&profile(u).role==='Seller'&&u.access_policy?.manager===id&&u.access_policy.createdBy===id&&!u.access_policy.archived,403,'Action unavailable.')
        check(!u.access_policy?.review&&profile(u).suspended!==suspended&&(suspended||u.access_policy.pausedBy===id),409,'Refresh the seller list.')
        await query('UPDATE cv_users SET access_policy=access_policy||$1::jsonb,session_version=session_version+1 WHERE id=$2',JSON.stringify({suspended,pausedBy:suspended?id:null}),target)
        await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2),($3,$4)',id,'Seller '+u.name+(suspended?' suspended':' reactivated'),target,'Administrator updated account access')
      })
      return send({ok:true})
    }

    async function recentEvents(creator=''){
      const events=await sql(`SELECT u.name,a.event,a.occurred,c.name AS creator
        FROM cv_audit a JOIN cv_users u ON u.id=a.owner
        LEFT JOIN cv_users c ON c.id::text=u.access_policy->>'createdBy'
        WHERE $1::text='' OR u.id::text=$1 OR c.id::text=$1
        ORDER BY a.id DESC LIMIT 100`,creator)
      return events.rows.map(e=>e.name===internal?{...e,name:reserved}:e)
    }
    if(endpoint==='POST /admin/api/events'){
      const {creator}=await body(req,1024)||{}
      check(typeof creator==='string'&&/^[1-9]\d{0,17}$/.test(creator),400,'Invalid admin.')
      return send({events:await recentEvents(creator)})
    }
    if(id===root&&endpoint==='GET /admin/api/request-count')return send(await one("SELECT count(*)::int AS count FROM cv_users WHERE access_policy->>'review'='waiting'"))
    if(endpoint==='GET /admin/api/events')return send({events:await recentEvents()})
    if(endpoint==='GET /admin/api/overview'){
      const users=await sql(`SELECT u.id,u.name,u.access_policy,
        a.last_login,a.last_activity,a.generations,a.generated_images,coalesce(i.bytes,0) AS bytes
        FROM cv_users u LEFT JOIN (SELECT owner,max(occurred) FILTER (WHERE event IN ('Signed in','Admin signed in')) AS last_login,
        max(occurred) AS last_activity,count(*) FILTER (WHERE event LIKE 'AI request completed%' AND occurred>=now()-interval '30 days')::int AS generations,
        count(*) FILTER (WHERE event='AI request completed · image' AND occurred>=now()-interval '30 days')::int AS generated_images
        FROM cv_audit GROUP BY owner) a ON a.owner=u.id
        LEFT JOIN (SELECT owner,sum(bytes) AS bytes FROM cv_images GROUP BY owner) i ON i.owner=u.id ORDER BY u.id DESC`)
      const events=await recentEvents()
      const db=await one('SELECT pg_database_size(current_database()) AS bytes')
      const writable=await require('node:fs/promises').access(folder,2).then(()=>true,()=>false)
      return send({me,services:await services(),paymentMode:billing.mode,domains:await branding.list(),settings:await settings(),backup:backupHealth,enabled,ai:ai.capabilities(),database:db.bytes,writable,redis:await redis.ping()==='PONG',
        users:users.rows.map(u=>({...profile(u),lastLogin:u.last_login,lastActivity:u.last_activity,generations:u.generations||0,generatedImages:u.generated_images||0,bytes:Number(u.bytes)})),events})
    }
    check(id===root,403,'Super Admin access required.')
    check(req.method==='POST',404,'Not found')
    const data=await body(req,32000)
    if(endpoint==='POST /admin/api/pricing')return send(await billing.pricing(id,data||{}))
    if(endpoint==='POST /admin/api/review'){
      const {target,decision}=data||{}
      check(typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target)&&target!==root&&['approve','reject'].includes(decision),400,'Invalid review.')
      return send(await locked(target,async(_,q)=>{
        const approve=decision==='approve'
        const result=await q(`UPDATE cv_users SET session_version=session_version+1,
          access_policy=(access_policy-'review'-'requested')||$2::jsonb
          WHERE id=$1 AND access_policy->>'review'='waiting' RETURNING name`,target,JSON.stringify(approve?{suspended:false}:{suspended:true,review:'rejected'}))
        check(result.rowCount,409,'Already reviewed. Refresh the queue.')
        await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',id,'Registration '+(approve?'approved':'rejected')+' · '+result.rows[0].name)
        return {ok:true}
      }))
    }
    if(endpoint==='POST /admin/api/service')return send(await setService(id,data))
    if(endpoint==='POST /admin/api/domain')return send(await branding.review(id,data))
    if(['POST /admin/api/billing','POST /admin/api/seller-services'].includes(endpoint)){
      check(typeof data?.target==='string'&&/^[1-9]\d{0,17}$/.test(data.target)&&data.target!==root,403,'Choose a seller.')
      const account=await one('SELECT id,name,access_policy FROM cv_users WHERE id=$1',data.target)
      check(account&&profile(account).role==='Seller'&&!profile(account).archived,403,'Choose a seller.')
      if(endpoint.endsWith("/seller-services"))return send(await vault.manage(id,data,branding,services,profile))
      return send(await billing.manage(data.target,data,id))
    }
    if(endpoint==='POST /admin/api/manage')return send(await manage(data,id))
    if(endpoint==='POST /admin/api/invite'){
      const name=String(data?.name||'').trim().toLowerCase()
      check((await settings()).registration&&/^[a-z0-9._-]{3,48}$/.test(name)&&name!==reserved,400,'Check username and registration settings.')
      check(!await one('SELECT id FROM cv_users WHERE name=$1',name),409,'Username already registered.')
      const code=token().slice(0,32)
      await redis.set(invitation(code),name,{EX:86400})
      await audit(id,'Issued invitation for '+name)
      return send({code})
    }
    if(endpoint==='POST /admin/api/settings'){
      const {brand,maintenance,registration,polling}=data||{}
      check(typeof brand==='string'&&brand.trim()&&brand.length<=50&&[maintenance,registration,polling].every(x=>typeof x==='boolean'),400,'Invalid platform settings.')
      const platform={brand:brand.trim(),maintenance,registration,polling}
      await locked(id,async(_,query)=>{
        await query("UPDATE cv_users SET access_policy=coalesce(access_policy,'{}')||$1::jsonb WHERE id=$2",JSON.stringify({platform}),id)
        await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',id,'Admin settings · registration '+registration+', maintenance '+maintenance+', polling '+polling)
      })
      return send({ok:true})
    }
    if(endpoint==='POST /admin/api/account'){
      const {target,role,suspended,text,images,plan,manager=''}=data||{}
      check(typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target)&&target!==root,403,'Protected account.')
      check(['Admin','Auditor','Seller'].includes(role)&&typeof suspended==='boolean'&&Number.isInteger(text)&&text>=0&&text<=300&&Number.isInteger(images)&&images>=0&&images<=50&&['Standard','Trial','Custom'].includes(plan),400,'Check account controls.')
      await locked(target,async(current,query)=>{
        check(current,404,'Account unavailable.')
        const before=(await query('SELECT name,access_policy FROM cv_users WHERE id=$1',target)).rows[0]
        check(before.name!==internal&&!before.access_policy?.archived&&!before.access_policy?.review&&!before.access_policy?.pending,409,'Restore or complete setup first.')
        check(typeof manager==='string'&&(!manager||role==='Seller'&&manager!==target&&/^[1-9]\d{0,17}$/.test(manager)),400,'Invalid assignment.')
        if(manager){
          const assigned=(await query('SELECT id,access_policy FROM cv_users WHERE id=$1 FOR SHARE',manager)).rows[0]
          check(assigned&&['Admin','Auditor'].includes(profile(assigned).role)&&!profile(assigned).suspended,400,'Assign an enabled admin or auditor.')
        }
        if(role==='Seller'){
          await query("UPDATE cv_users SET access_policy=access_policy-'manager'-'pausedBy' WHERE access_policy->>'manager'=$1",target)
        }
        await query('UPDATE cv_users SET access_policy=$1,session_version=session_version+1 WHERE id=$2',JSON.stringify({blockChat:data.blockChat===true,blockImages:data.blockImages===true,createdBy:before.access_policy?.createdBy,manager,staff:role==='Admin',auditor:role==='Auditor',suspended,text,images,plan}),target)
        await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2),($3,$4)',id,'Account '+target+' · '+role+' · '+(suspended?'suspended':'enabled')+' · '+plan+' · assigned '+(manager||'none')+' · limits '+text+'/'+images,target,'Administrator updated account access')
      })
      return send({ok:true})
    }
    check(false,404,'Not found')
  }
  return {route,settings,authorizeSignup,activate,root,services,service}
}
