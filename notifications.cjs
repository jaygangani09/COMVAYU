'use strict'
const balances=require('./inventory.js')
const {randomInt,randomUUID}=require('node:crypto')
const categories=['Inventory','Orders','Subscriptions','Payments','Team','Announcements']
function changes(before,after){
  const groups=new Map()
  function add(category,title,item){
    if(!groups.has(title))groups.set(title,{category,title,items:[]})
    groups.get(title).items.push(String(item).slice(0,100))
  }
  const old=balances(before?.[1]||[],before?.stock)
  const next=balances(after[1],after.stock)
  for(const p of after[1]){
    const item=next.get(p.id)
    if(['Low stock','Out of stock'].includes(item.status)&&old.get(p.id)?.status!==item.status)
      add('Inventory',item.status,(p.Product||p.SKU||'Product')+' · '+item.available+' available')
  }
  const key=r=>JSON.stringify([r.Marketplace,r['Order ID'],r.SKU.trim().toLowerCase()])
  const orders=new Map((before?.orders||[]).map(r=>[key(r),r.Status]))
  for(const r of after.orders||[]){
    const previous=orders.get(key(r))
    const label=r.Marketplace+' · '+r['Order ID']+' · '+r.SKU
    if(r.Status==='Cancelled'&&previous!=='Cancelled')add('Orders','Order cancelled',label)
    else if(!previous)add('Orders','New order',label)
  }
  return [...groups.values()].map(({category,title,items})=>({category,title,message:items.slice(0,3).join(', ')+(items.length>3?' and '+(items.length-3)+' more':'')}))
}
module.exports=async function notifications({vault,service=async()=>true,sql,one,redis,check,body,locked,transport=fetch,env=process.env}){
  const apiKey=env.RESEND_API_KEY,from=env.COMVAYU_EMAIL_FROM
  const enabled=!!(apiKey&&from)
  async function sender(id,q=sql){
    if(!await service('Resend',q))return null
    const row=await vault?.get(id,'Resend',q)
    if(row===false)return null
    return row?{apiKey:row.RESEND_API_KEY,from:row.COMVAYU_EMAIL_FROM}:enabled?{apiKey,from}:null
  }
  await sql(`
    ALTER TABLE cv_users ADD COLUMN IF NOT EXISTS mail_settings jsonb;
    CREATE TABLE IF NOT EXISTS cv_notifications(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner bigint NOT NULL REFERENCES cv_users(id) ON DELETE CASCADE,
      category text NOT NULL, title text NOT NULL, message text NOT NULL, created timestamptz DEFAULT now(),
      seen boolean NOT NULL DEFAULT false, dedupe text, delivery text, attempts integer DEFAULT 0, due timestamptz DEFAULT now(),
      UNIQUE(owner,dedupe));
    CREATE INDEX IF NOT EXISTS cv_inbox ON cv_notifications(owner,id DESC);
    CREATE INDEX IF NOT EXISTS cv_unread ON cv_notifications(owner) WHERE NOT seen;
    CREATE INDEX IF NOT EXISTS cv_outbox ON cv_notifications(due) WHERE delivery IS NOT NULL;
  `)
  const insert=`INSERT INTO cv_notifications(owner,category,title,message,dedupe,delivery)
    SELECT id,$1,$2,$3,$4,CASE WHEN $5 AND mail_settings->'topics' ? $1 THEN mail_settings->>'email' END FROM cv_users WHERE `
  const eligible=`NOT (coalesce(access_policy,'{}') @> '{"suspended":true}' OR coalesce(access_policy,'{}') @> '{"archived":true}')`
  async function add(q,owner,category,title,message,key=null){
    await q(insert+'id=$6 ON CONFLICT DO NOTHING',category,title,message,key,!!await sender(owner,q),owner)
  }
  async function workspace(q,owner,previous,next,name='My business'){
    for(const n of changes(previous,next))await add(q,owner,n.category,n.title,name+' · '+n.message)
  }
  async function announce(actor,master,root,req){
    const {message}=await body(req,4096)||{}
    check(typeof message==='string'&&message.trim()&&message.length<=500,400,'Enter an announcement of up to 500 characters.')
    const key='cv:announce:'+actor.id
    const [count]=await redis.multi().incr(key).expire(key,3600,'NX').exec()
    check(count<=10,429,'Announcement limit reached. Try again later.')
    return locked(actor.id,async(_,q)=>{
      const result=await q(insert+eligible+` AND id<>$6 AND NOT coalesce((access_policy->>'staff')::boolean,false)
        AND NOT coalesce((access_policy->>'auditor')::boolean,false)
        AND NOT coalesce((access_policy->>'pending')::boolean,false)
        AND ($7 OR (access_policy->>'manager'=$8 AND access_policy->>'createdBy'=$8))`,
        'Announcements',master?'Platform announcement':'Announcement from '+actor.name,message.trim(),null,await service('Resend',q),root,master,actor.id)
      await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',actor.id,'Announcement sent · '+result.rowCount+' sellers')
      return {count:result.rowCount}
    })
  }
  async function mail({apiKey,from},to,subject,text,key){
    const response=await transport('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json','Idempotency-Key':key},
      body:JSON.stringify({from,to:[to],subject:'COMVAYU · '+subject,text})})
    if(!response.ok)throw Error('Mail unavailable')
  }
  async function remind(){
    const rows=await sql(`SELECT * FROM (SELECT DISTINCT ON (owner) id,owner,plan,expires,renews,stopping,status FROM cv_subscriptions ORDER BY owner,id DESC) s
      WHERE expires BETWEEN now()-interval '24 hours' AND now()+interval '7 days'`)
    for(const s of rows.rows){
      const renew=s.renews&&!s.stopping&&s.status==='active'
      const date=renew?s.renews:s.expires
      const remaining=date-Date.now()
      const title=s.status==='trial'?(remaining<=0?'Trial ended':'Trial expiring'):remaining<=0?'Subscription term ended':renew?'Upcoming renewal':'Subscription expiring'
      await add(sql,s.owner,'Subscriptions',title,s.plan+' · '+date.toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST',
        [s.id,title,date.getTime(),remaining<=86400000?1:7].join(':'))
    }
  }
  async function deliver(){
    if(!await service('Resend'))return
    for(let i=0;i<10;i++){
      const n=await one(`UPDATE cv_notifications SET due=now()+interval '5 minutes',attempts=attempts+1 WHERE id=(
        SELECT id FROM cv_notifications WHERE delivery IS NOT NULL AND due<=now() ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`)
      if(!n)return
      try{
        const user=await one("SELECT id FROM cv_users WHERE id=$1 AND mail_settings->>'email'=$2 AND mail_settings->'topics' ? $3 AND "+eligible,n.owner,n.delivery,n.category)
        const credentials=user&&await sender(n.owner)
        if(credentials)await mail(credentials,n.delivery,n.title,n.message+'\n\nManage email preferences in COMVAYU → Notifications.','notification-'+n.id+'-'+n.created.getTime())
      }catch{if(n.attempts<4)continue}
      await sql('UPDATE cv_notifications SET delivery=NULL WHERE id=$1',n.id)
    }
  }
  async function inbox(user,req){
    const id=user.id
    const codeKey='cv:verify-mail:'+id
    if(req.method==='POST'){
      const {action,target,seen,email,code,topics}=await body(req,2048)||{}
      if(action==='all')await sql('UPDATE cv_notifications SET seen=true WHERE owner=$1 AND NOT seen',id)
      else if(action==='seen'){
        check(typeof seen==='boolean'&&typeof target==='string'&&/^[1-9]\d{0,17}$/.test(target),400,'Invalid notification.')
        check((await sql('UPDATE cv_notifications SET seen=$1 WHERE owner=$2 AND id=$3',seen,id,target)).rowCount,404,'Notification unavailable.')
      }else if(action==='code'){
        const credentials=await sender(id)
        check(credentials,503,'Email delivery is unavailable.')
        check(typeof email==='string'&&email.length<=254&&/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email),400,'Check the email address.')
        for(const key of ['cv:mail-user:'+id,'cv:mail-address:'+email.toLowerCase()]){
          const [count]=await redis.multi().incr(key).expire(key,3600,'NX').exec()
          check(count<=3,429,'Verification limit reached. Try later.')
        }
        const pin=String(randomInt(100000,1000000))
        await redis.set(codeKey,JSON.stringify({pin,email}),{EX:600})
        try{await mail(credentials,email,'Verify your address','Your verification code is '+pin+'. It expires in 10 minutes.',randomUUID())}
        catch{check(false,503,'Verification email could not be sent.')}
      }else if(action==='verify'){
        const pending=JSON.parse(await redis.getDel(codeKey)||'null')
        check(pending&&pending.pin===code,400,'Incorrect or expired code. Request another code.')
        await sql('UPDATE cv_users SET mail_settings=$1 WHERE id=$2',JSON.stringify({email:pending.email,topics:[]}),id)
      }else if(action==='preferences'){
        check(Array.isArray(topics)&&topics.length<=categories.length&&topics.every(t=>categories.includes(t)),400,'Invalid email categories.')
        check((await sql("UPDATE cv_users SET mail_settings=jsonb_set(mail_settings,'{topics}',$1::jsonb) WHERE id=$2 AND mail_settings IS NOT NULL",JSON.stringify(topics),id)).rowCount,400,'Verify an address first.')
      }else if(action==='disconnect'){
        await redis.del(codeKey)
        await sql('UPDATE cv_users SET mail_settings=NULL WHERE id=$1',id)
      }else check(false,400,'Unknown notification action.')
      return {ok:true}
    }
    const unread=Number((await one('SELECT count(*) AS n FROM cv_notifications WHERE owner=$1 AND NOT seen',id)).n)
    if(req.url.endsWith('/count'))return {unread}
    const cursor=req.url.split('?before=')[1]||null
    const result=await sql('SELECT id,category,title,message,created,seen FROM cv_notifications WHERE owner=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 31',id,cursor)
    const preferences=(await one('SELECT mail_settings FROM cv_users WHERE id=$1',id)).mail_settings
    return {unread,items:result.rows.slice(0,30),more:result.rows.length>30,enabled:!!await sender(id),categories,preferences}
  }
  return {configured:enabled,add,workspace,announce,remind,deliver,inbox}
}
module.exports.changes=changes
