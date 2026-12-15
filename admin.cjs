const {timingSafeEqual}=require('node:crypto')
module.exports=async function administration({sql,one,redis,read,check,body,token,hash,secretDigest,audit,locked,backupHealth,enabled,ai,secure,folder}){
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
  const dashboard=read('admin.html')
  const login=read('login.html').replace('Welcome back','Administrator sign-in').replace('Sign in to your private listing workspace.',dedicated?'Use your administrator credentials. Admin access expires after 30 minutes.':'Use your authorized COMVAYU account. Admin access expires after 30 minutes.').replace('id="toggle"','hidden id="toggle"').replace("'/api/login'","'/admin/login'").replace("location.replace('/')","location.replace('/admin')")
  const loginHash=hash(login.split('<script>')[1].split('</script>')[0].replaceAll('\r\n','\n')).toString('base64')
  const defaults={registration:true,maintenance:false,polling:true,brand:'COMVAYU'}
  async function settings(){
    if(!root)return defaults
    const row=await one("SELECT access_policy->'platform' AS config FROM cv_users WHERE id=$1",root)
    return {...defaults,...row?.config}
  }
  function profile(u){
    const p=u.access_policy||{}
    return {id:u.id,name:u.id===root&&dedicated?reserved:u.name,role:u.id===root?'Super Admin':root&&p.auditor?'Auditor':'Seller',suspended:!!p.suspended,text:p.text??30,images:p.images??5,plan:p.plan||'Standard'}
  }
  const invitation=code=>'cv:signup:'+hash(code).toString('hex')
  async function authorizeSignup(name,code,invite){
    check(name!==reserved&&(await settings()).registration,403,'Registration unavailable.')
    if(invite&&timingSafeEqual(hash(invite),hash(code)))return
    const key=invitation(code)
    check(await redis.get(key)===name&&await redis.getDel(key)===name,403,'A valid workspace invitation is required.')
  }
  async function route(req,res,send){
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'sha256-"+loginHash+"'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    const endpoint=req.method+' '+req.url
    const sid=req.headers.cookie?.match(/(?:^|; *)cv_admin=([a-f0-9]{64})(?:;|$)/)?.[1]||''
    const session=v=>'cv:admin:'+hash(v).toString('hex')
    const cookie=(key,age)=>res.setHeader('Set-Cookie','cv_admin='+key+'; Path=/admin; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''))
    if(endpoint==='POST /admin/login'){
      const input=await body(req,4096)
      const name=String(input?.name||'').trim().toLowerCase()
      check(/^[a-z0-9._-]{3,48}$/.test(name)&&typeof input.password==='string'&&input.password.length>=12&&input.password.length<=256,400,'Check your sign-in details.')
      const limit='cv:admin-attempts:'+name
      const [attempts]=await redis.multi().incr(limit).expire(limit,600,'NX').exec()
      check(attempts<=6,429,'Too many attempts. Try again later.')
      const separate=dedicated&&name===reserved
      const row=await one('SELECT id,salt,digest,session_version,access_policy FROM cv_users WHERE name=$1',separate?internal:name)
      if(separate&&row&&root){
        row.salt=adminSalt
        row.digest=adminDigest
      }
      const digest=await secretDigest(input.password,row?.salt||token())
      if(!row||!timingSafeEqual(digest,row.digest)||profile(row).role==='Seller'||profile(row).suspended){
        if(row)await audit(row.id,'Admin sign-in denied')
        check(false,403,'Administrator access denied.')
      }
      const key=token()
      await audit(row.id,'Admin signed in')
      await redis.multi().del(limit).del(session(sid)).set(session(key),row.id+':'+row.session_version,{EX:1800}).exec()
      cookie(key,1800)
      return send({ok:true})
    }
    const [id,version]=(sid&&await redis.get(session(sid))||'').split(':')
    const user=id&&await one('SELECT id,name,access_policy FROM cv_users WHERE id=$1 AND session_version=$2',id,version)
    const me=user&&profile(user)
    const authorized=me&&!me.suspended&&me.role!=='Seller'
    if(endpoint==='GET /admin'||endpoint==='GET /admin/')return send(authorized?dashboard:login,'text/html; charset=utf-8')
    check(authorized,401,'Sign in to administration.')
    if(endpoint==='POST /admin/logout'){
      await redis.del(session(sid))
      cookie('',0)
      await audit(id,'Admin signed out')
      return send({ok:true})
    }
    if(endpoint==='GET /admin/app.js')return send(read('admin.js'),'text/javascript; charset=utf-8')
    if(endpoint==='GET /admin/api/overview'){
      const users=await sql(`SELECT u.id,u.name,u.access_policy,
        a.last_login,a.last_activity,a.generations,a.generated_images,coalesce(i.bytes,0) AS bytes
        FROM cv_users u LEFT JOIN (SELECT owner,max(occurred) FILTER (WHERE event IN ('Signed in','Account created','Admin signed in')) AS last_login,
        max(occurred) AS last_activity,count(*) FILTER (WHERE event LIKE 'AI request completed%' AND occurred>=now()-interval '30 days')::int AS generations,
        count(*) FILTER (WHERE event='AI request completed · image' AND occurred>=now()-interval '30 days')::int AS generated_images
        FROM cv_audit GROUP BY owner) a ON a.owner=u.id
        LEFT JOIN (SELECT owner,sum(bytes) AS bytes FROM cv_images GROUP BY owner) i ON i.owner=u.id ORDER BY u.id DESC`)
      const events=await sql('SELECT u.name,a.event,a.occurred FROM cv_audit a JOIN cv_users u ON u.id=a.owner ORDER BY a.id DESC LIMIT 100')
      const db=await one('SELECT pg_database_size(current_database()) AS bytes')
      const writable=await require('node:fs/promises').access(folder,2).then(()=>true,()=>false)
      return send({me,settings:await settings(),backup:backupHealth,enabled,ai:ai.capabilities(),database:db.bytes,writable,redis:await redis.ping()==='PONG',
        users:users.rows.map(u=>({...profile(u),lastLogin:u.last_login,lastActivity:u.last_activity,generations:u.generations||0,generatedImages:u.generated_images||0,bytes:Number(u.bytes)})),events:events.rows.map(e=>e.name===internal?{...e,name:reserved}:e)})
    }
    check(id===root,403,'Super Admin access required.')
    check(req.method==='POST',404,'Not found')
    const data=await body(req,4096)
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
      const {target,role,suspended,text,images,plan}=data||{}
      check(typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target)&&target!==root,403,'Protected account.')
      check(['Auditor','Seller'].includes(role)&&typeof suspended==='boolean'&&Number.isInteger(text)&&text>=0&&text<=300&&Number.isInteger(images)&&images>=0&&images<=50&&['Standard','Trial','Custom'].includes(plan),400,'Check account controls.')
      await locked(target,async(current,query)=>{
        check(current,404,'Account unavailable.')
        await query('UPDATE cv_users SET access_policy=$1,session_version=session_version+1 WHERE id=$2',JSON.stringify({auditor:role==='Auditor',suspended,text,images,plan}),target)
        await query('INSERT INTO cv_audit(owner,event) VALUES($1,$2),($3,$4)',id,'Account '+target+' · '+role+' · '+(suspended?'suspended':'enabled')+' · '+plan+' · limits '+text+'/'+images,target,'Administrator updated account access')
      })
      return send({ok:true})
    }
    check(false,404,'Not found')
  }
  return {route,settings,authorizeSignup,root}
}
