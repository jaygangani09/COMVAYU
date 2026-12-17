const crypto=require('node:crypto')
const aiFields=['Provider','Account','Key','Rate']
const fields={
 AIText:aiFields,AIImage:aiFields,
 Razorpay:['CUSTOMER_KEY_ID','CUSTOMER_KEY_SECRET','CUSTOMER_WEBHOOK_SECRET','RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET',...['BASIC','PRO','ENTERPRISE'].flatMap(p=>['MONTHLY','YEARLY'].map(c=>'RAZORPAY_PLAN_'+p+'_'+c))],
 Resend:['RESEND_API_KEY','COMVAYU_EMAIL_FROM'],
 Amazon:['AMAZON_CLIENT_ID','AMAZON_CLIENT_SECRET','AMAZON_REFRESH_TOKEN'],
 Flipkart:['FLIPKART_APP_ID','FLIPKART_APP_SECRET'],
 Meesho:['MEESHO_BRIDGE_SECRET'],Domains:['hostname']
}
module.exports=async({sql,check,locked,token})=>{
 await sql(`CREATE TABLE IF NOT EXISTS cv_ai_usage(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,owner bigint REFERENCES cv_users(id),kind text NOT NULL,provider text NOT NULL,paise integer NOT NULL,created timestamptz DEFAULT now());
 ALTER TABLE cv_ai_usage ADD COLUMN IF NOT EXISTS input_tokens bigint, ADD COLUMN IF NOT EXISTS output_tokens bigint, ADD COLUMN IF NOT EXISTS total_tokens bigint, ADD COLUMN IF NOT EXISTS source text DEFAULT 'seller';
 CREATE INDEX IF NOT EXISTS cv_ai_owner ON cv_ai_usage(owner,created)`)
 const raw=process.env.COMVAYU_SELLER_KEY
 const key=/^[a-f0-9]{64}$/i.test(raw||'')?Buffer.from(raw,'hex'):null
 await sql(`CREATE TABLE IF NOT EXISTS cv_seller_services(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,owner bigint REFERENCES cv_users(id) ON DELETE CASCADE,
 service text NOT NULL,config text NOT NULL,enabled boolean NOT NULL DEFAULT false, UNIQUE(owner,service))`)
 function seal(owner,name,values){
  const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv)
  c.setAAD(Buffer.from(owner+':'+name))
  return Buffer.concat([iv,c.update(JSON.stringify(values)),c.final(),c.getAuthTag()]).toString('base64')
 }
 function open(owner,name,config){
  const b=Buffer.from(config,'base64'),d=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12))
  d.setAAD(Buffer.from(owner+':'+name))
  d.setAuthTag(b.subarray(-16))
  return JSON.parse(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]))
 }
 async function get(owner,name,q=sql){
  const r=(await q('SELECT s.*,u.access_policy AS p FROM cv_seller_services s JOIN cv_users u ON u.id=s.owner WHERE owner=$1 AND service=$2',owner,name)).rows[0]
  if(!r)return null
  if(!r.enabled||!key||['staff','auditor','pending','archived','suspended'].some(k=>r.p?.[k]))return false
  try{return open(owner,name,r.config)}catch{return false}
 }
 async function manage(root,{target,action,name,values},branding,services,profile){
  return locked(target,async(_,q)=>{
   const seller=profile((await q('SELECT id,access_policy FROM cv_users WHERE id=$1',target)).rows[0])
   check(seller.role==='Seller'&&!seller.pending&&!seller.review&&!seller.archived,403,'Choose a seller.')
   if(action!=='summary'){
    check(Object.hasOwn(fields,name)&&(['save','activate','deactivate'].includes(action)||action==='global'&&fields[name]===aiFields),400,'Invalid service action.')
    if(action!=='deactivate')check(key,503,'Seller encryption key unavailable.')
    if(action==='global'){
     await q('DELETE FROM cv_seller_services WHERE owner=$1 AND service=$2',target,name)
    }else if(action==='save'){
     const clean={}
     for(const k of fields[name]){
      if(k==='Account'&&values?.Provider==='OpenAI')continue
      const v=values?.[k]
      if(name==='Razorpay'&&!v)continue
      check(typeof v==='string'&&v.trim()&&v.length<=4096&&!/[\r\n\0]/.test(v),400,'Check required fields.')
      clean[k]=v.trim()
     }
     if(fields[name]===aiFields){
      check(['OpenAI','Cloudflare'].includes(clean.Provider)&&/^[!-~]{10,512}$/.test(clean.Key),400,'Check the provider and API key.')
      check(clean.Provider==='OpenAI'||/^[a-f0-9]{32}$/i.test(clean.Account),400,'Enter a 32-character Cloudflare account ID.')
      check(/^\d{1,5}(\.\d{1,2})?$/.test(clean.Rate),400,'Enter a nonnegative INR rate with up to two decimal places.')
      clean.paise=Math.round(Number(clean.Rate)*100)
     }
     if(name==='Razorpay'){
      const customer=Object.keys(clean).some(k=>k.startsWith('CUSTOMER_'))
      const platform=Object.keys(clean).some(k=>k.startsWith('RAZORPAY_'))
      check(customer||platform,400,'Complete at least one payment section.')
      if(customer)check(/^rzp_(test|live)_\w+$/.test(clean.CUSTOMER_KEY_ID)&&clean.CUSTOMER_KEY_SECRET&&clean.CUSTOMER_WEBHOOK_SECRET,400,'Complete customer payment credentials.')
      if(platform){
       check(/^rzp_(test|live)_\w+$/.test(clean.RAZORPAY_KEY_ID)&&clean.RAZORPAY_KEY_SECRET&&clean.RAZORPAY_WEBHOOK_SECRET,400,'Complete platform payment credentials.')
       const plans=Object.entries(clean).filter(([k])=>k.startsWith('RAZORPAY_PLAN_'))
       check(plans.length&&plans.every(([,v])=>/^plan_[A-Za-z0-9]+$/.test(v)),400,'Enter at least one valid subscription plan ID.')
       clean.RAZORPAY_MODE=clean.RAZORPAY_KEY_ID.split('_')[1]
       check(!customer||clean.CUSTOMER_KEY_ID!==clean.RAZORPAY_KEY_ID&&clean.CUSTOMER_WEBHOOK_SECRET!==clean.RAZORPAY_WEBHOOK_SECRET,400,'Use separate merchant and platform accounts and webhook secrets.')
      }
     }
     if(name==='Meesho')check(clean.MEESHO_BRIDGE_SECRET.length>=32,400,'Use at least 32 characters.')
     if(name==='Resend')check(/@[^\s]+\./.test(clean.COMVAYU_EMAIL_FROM),400,'Enter a sender address.')
     if(name==='Domains'){
      const h=clean.hostname.toLowerCase()
      check(branding.validHost(h),400,'Enter a public hostname.')
      const result=await q('UPDATE cv_businesses SET hostname=$1,challenge=$2,verified=NULL,approved=false WHERE owner=$3 AND original AND hostname IS DISTINCT FROM $1',h,token(),target)
      check(result.rowCount||(await q('SELECT id FROM cv_businesses WHERE owner=$1 AND original',target)).rowCount,409,'Seller must open their workspace first.')
     }
     await q('INSERT INTO cv_seller_services(owner,service,config) VALUES($1,$2,$3) ON CONFLICT(owner,service) DO UPDATE SET config=excluded.config,enabled=false',target,name,seal(target,name,clean))
    }else{
     const row=(await q('SELECT config FROM cv_seller_services WHERE owner=$1 AND service=$2',target,name)).rows[0]
     check(row,409,'Configure first.')
     if(action==='activate'){
      check(fields[name]===aiFields||(await services(q))[name].active,409,'Activate the platform switch in Settings first.')
      try{open(target,name,row.config)}catch{check(false,409,'Replace credentials first.')}
     }
     await q('UPDATE cv_seller_services SET enabled=$3 WHERE owner=$1 AND service=$2',target,name,action==='activate')
    }
    if(name==='Resend'&&action!=='activate')await q('UPDATE cv_notifications SET delivery=NULL WHERE owner=$1 AND delivery IS NOT NULL',target)
    await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',root,'Seller #'+target+' · '+name+' · '+action)
   }
   const rows=(await q('SELECT service,enabled,config FROM cv_seller_services WHERE owner=$1',target)).rows
   const gates=await services(q)
   return {ready:!!key,items:Object.entries(fields).map(([name,fields])=>{
    const row=rows.find(r=>r.service===name)
    let info=''
    if(row&&fields===aiFields)try{
     const c=open(target,name,row.config)
     info=c.Provider+' · ₹'+(c.paise/100).toFixed(2)+' each'
    }catch{info='Replace key'}
    return {name,fields,info,saved:!!row,active:!!row?.enabled,master:fields===aiFields||gates[name].active}
   })}
  })
 }
 return {get,manage,seal,open}
}
