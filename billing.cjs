'use strict'
const {createHmac,timingSafeEqual}=require('node:crypto')
const plans={
  Free:{text:30,images:5,storage:50,businesses:2,seats:2},
  Basic:{text:60,images:10,storage:100,businesses:4,seats:5},
  Pro:{text:150,images:25,storage:200,businesses:10,seats:15},
  Enterprise:{text:300,images:50,storage:400,businesses:30,seats:50}
}
const cycles=['monthly','yearly']
const closed=['cancelled','expired','completed','replaced']
const hosted=url=>typeof url==='string'&&/^https:\/\/(?:rzp\.io|rzp\.co|(?:[a-z0-9-]+\.)?razorpay\.com)\/[a-zA-Z0-9_/?&=.-]+$/.test(url)
function nextPeriod(start,cycle){
  const d=new Date(start),day=d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth()+(cycle==='monthly'?1:12))
  const end=new Date(d)
  end.setUTCMonth(end.getUTCMonth()+1,0)
  d.setUTCDate(Math.min(day,end.getUTCDate()))
  return d
}
module.exports=async function billing({vault,service,notifications,sql,one,redis,locked,check,body,env=process.env,transport=fetch}){
  await sql(`
    CREATE TABLE IF NOT EXISTS cv_subscriptions(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner bigint NOT NULL REFERENCES cv_users(id),
      plan text NOT NULL, cycle text NOT NULL, status text NOT NULL, provider text UNIQUE,
      price integer, remote_plan text, checkout text, expires timestamptz, renews timestamptz,
      created timestamptz DEFAULT now(), last_event bigint DEFAULT 0, stopping boolean DEFAULT false);
    CREATE INDEX IF NOT EXISTS cv_sub_owner ON cv_subscriptions(owner,id DESC);
    CREATE TABLE IF NOT EXISTS cv_payments(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, subscription bigint NOT NULL REFERENCES cv_subscriptions(id),
      payment text UNIQUE NOT NULL, invoice text, amount integer NOT NULL, paid timestamptz NOT NULL);
  `)
  await sql('ALTER TABLE cv_subscriptions ADD COLUMN IF NOT EXISTS gateway text')
  await sql('CREATE TABLE IF NOT EXISTS cv_pricing(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text, code text, config jsonb NOT NULL, UNIQUE(kind,code))')
  const proposals={Basic:[499,4999],Pro:[999,9999],Enterprise:[2499,24999]}
  async function catalog(q=sql,kind='plan'){
    const rows=(await q('SELECT code,config FROM cv_pricing WHERE kind=$1 ORDER BY id',kind)).rows
    return {...(kind==='plan'?plans:{}),...Object.fromEntries(rows.map(r=>[r.code,r.config]))}
  }
  const valid=name=>typeof name==='string'&&/^[A-Z][A-Za-z0-9_-]{1,23}$/.test(name)
  function rupees(value){
    check(typeof value==='string'&&/^[1-9]\d{0,6}(\.\d{1,2})?$/.test(value),400,'Enter a positive INR price of at least ₹1.')
    return Math.round(Number(value)*100)
  }
  async function save(q,kind,code,value,admin){
    await q('INSERT INTO cv_pricing(kind,code,config) VALUES($1,$2,$3) ON CONFLICT(kind,code) DO UPDATE SET config=excluded.config',kind,code,JSON.stringify(value))
    await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',admin,'Pricing · '+kind+' · '+code+' updated')
    return {ok:true}
  }
  const features=['Amazon','Flipkart','Meesho','API','Domains']
  const allowed=async(owner,key,q=sql)=>!(await limits(owner,q)).disabled?.includes(key)
  async function report(){
    const metrics=await one(`WITH current_terms AS (
      SELECT DISTINCT ON(owner) * FROM cv_subscriptions ORDER BY owner,id DESC
    ) SELECT count(*) FILTER(WHERE expires>now()) AS active,
      count(*) FILTER(WHERE status='trial' AND expires>now()) AS trials,
      count(*) FILTER(WHERE status IN ('pending','halted')) AS failed,
      coalesce(round(sum(price::numeric / CASE WHEN cycle='yearly' THEN 12 ELSE 1 END)
        FILTER(WHERE provider IS NOT NULL AND status='active' AND NOT stopping AND expires>now())),0) AS mrr,
      (SELECT coalesce(sum(amount),0) FROM cv_payments) AS gross,
      (SELECT coalesce(sum((config->>'amount')::bigint),0) FROM cv_pricing WHERE kind='refund' AND config->>'status'='Recorded') AS refunds
      FROM current_terms`)
    const requests=(await sql(`SELECT u.name,p.kind,p.code,p.config FROM cv_pricing p JOIN cv_users u ON u.id::text=p.config->>'owner'
      WHERE p.kind IN ('change','refund') AND p.config->>'status'='Pending' ORDER BY p.id`)).rows
    return {metrics,requests}
  }
  async function discounts(q){
    const best={}
    for(const [code,c] of Object.entries(await catalog(q,'coupon'))){
      if(c.auto&&c.active&&c.until>Date.now()&&(!best[c.plan]||best[c.plan].percent<c.percent))best[c.plan]={code,percent:c.percent}
    }
    return best
  }
  async function pricing(admin,d){
    if(d.action==='list')return {...await report(),features,plans:await catalog(),coupons:await catalog(sql,'coupon'),proposals}
    if(d.action==='resolve'){
      check(['refund','change'].includes(d.kind)&&typeof d.code==='string',400,'Invalid request.')
      return locked(admin,async(_,q)=>{
        const r=(await q("SELECT config FROM cv_pricing WHERE kind=$1 AND code=$2 FOR UPDATE",d.kind,d.code)).rows[0]?.config
        check(r?.status==='Pending'&&r.created===d.created,409,'Refresh requests.')
        if(d.accept&&d.kind==='refund'){
          check(typeof d.reference==='string'&&/^[A-Za-z0-9_-]{3,64}$/.test(d.reference),400,'Enter the completed refund reference.')
          check(!(await q("SELECT 1 FROM cv_pricing WHERE kind='refund' AND config->>'reference'=$1",d.reference)).rowCount,409,'Reference already used.')
          r.reference=d.reference
        }
        r.status=d.accept?(d.kind==='refund'?'Recorded':'Reviewed'):'Declined'
        await notifications.add(q,r.owner,d.kind==='refund'?'Payments':'Subscriptions',d.kind==='refund'?'Refund update':'Plan request',d.code+' · '+r.status)
        return save(q,d.kind,d.code,r,admin)
      })
    }
    return locked(admin,async(_,q)=>{
      const all=await catalog(q),p=d.plan
      check(valid(p),400,'Use a plan name starting with a capital letter.')
      if(d.action==='coupon'){
        check(all[p]&&p!=='Free'&&typeof d.code==='string'&&/^[A-Z0-9_-]{3,24}$/.test(d.code)&&Number.isInteger(d.percent)&&d.percent>=1&&d.percent<=99&&Number.isInteger(d.days)&&d.days>=1&&d.days<=365,400,'Check coupon details.')
        return save(q,'coupon',d.code,{plan:p,auto:d.auto===true,percent:d.percent,until:Date.now()+d.days*86400000,active:d.active===true},admin)
      }
      check(d.action==='plan'&&(d.create?!Object.keys(all).some(n=>n.toLowerCase()===p.toLowerCase())&&Object.keys(all).length<64:!!all[p]),409,'Check plan name or refresh pricing.')
      const trialDays=d.trialDays??0
      check(Number.isInteger(trialDays)&&trialDays>=0&&trialDays<=90,400,'Trial length must be 0–90 days.')
      const value={disabled:features.filter(k=>Array.isArray(d.disabled)&&d.disabled.includes(k)),trialDays:p==='Free'?0:trialDays,active:p==='Free'||d.active===true}
      for(const k of Object.keys(plans.Free)){
        check(Number.isInteger(d[k])&&d[k]>=(k==='businesses'?1:0)&&d[k]<=1000000,400,'Invalid limit for '+k)
        value[k]=d[k]
      }
      if(p!=='Free')for(const c of cycles)value[c]=rupees(d[c])
      return save(q,'plan',p,value,admin)
    })
  }
  async function rates(owner,q=sql){
    return (await q("SELECT config FROM cv_pricing WHERE kind='seller' AND code=$1",String(owner))).rows[0]?.config||{}
  }
  function gateway(env){
  const key=env.RAZORPAY_KEY_ID,secret=env.RAZORPAY_KEY_SECRET,hook=env.RAZORPAY_WEBHOOK_SECRET
  const ready=!!(key&&secret&&hook&&['test','live'].includes(env.RAZORPAY_MODE)&&key.startsWith('rzp_'+env.RAZORPAY_MODE+'_'))
  const planId=(plan,cycle)=>env['RAZORPAY_PLAN_'+plan.toUpperCase()+'_'+cycle.toUpperCase()]
  const configured=ready&&Object.keys(plans).slice(1).some(p=>cycles.some(c=>/^plan_[a-zA-Z0-9]+$/.test(planId(p,c)||'')))
  async function api(path,data){
    check(ready,503,'Checkout is not configured.')
    let response
    try{
      response=await transport('https://api.razorpay.com/v1/'+path,{method:data?'POST':'GET',signal:AbortSignal.timeout(8000),
        headers:{Authorization:'Basic '+Buffer.from(key+':'+secret).toString('base64'),'Content-Type':'application/json'},body:JSON.stringify(data)})
      if(response.ok)return await response.json()
    }catch{}
    check(false,502,'Razorpay did not confirm the request. Check the subscription before retrying.')
  }
  const cache=new Map()
  async function price(plan,cycle,refresh=false){
    const id=planId(plan,cycle)
    if(!ready||!/^plan_[a-zA-Z0-9]+$/.test(id||''))return null
    if(!refresh&&cache.get(id+cycle)?.until>Date.now())return cache.get(id+cycle).amount
    const p=await api('plans/'+id)
    check(p.id===id&&p.period===cycle&&p.interval===1&&p.item?.currency==='INR'&&Number.isSafeInteger(p.item.amount)&&p.item.amount>0,502,'Check the Razorpay plan settings.')
    cache.set(id+cycle,{amount:p.item.amount,until:Date.now()+300000})
    return p.item.amount
  }
  return {api,price,ready,hook,planId,configured,mode:env.RAZORPAY_MODE}
  }
  const platform=gateway(env)
  async function currentGateway(owner,q=sql){
    const config=await vault?.get(owner,'Razorpay',q)
    if(config===false)return {configured:false,price:async()=>null}
    const custom=config?.RAZORPAY_KEY_ID
    const result=custom?gateway(config):platform
    return {...result,customer:config?.CUSTOMER_KEY_ID?config:null,custom:custom?Object.fromEntries(Object.entries(config).filter(([k])=>k.startsWith('RAZORPAY_'))):null}
  }
  const original=row=>row.gateway?gateway(vault.open(row.owner,'subscription',row.gateway)):platform
  async function latest(owner,q=sql){
    return (await q('SELECT * FROM cv_subscriptions WHERE owner=$1 ORDER BY id DESC LIMIT 1',owner)).rows[0]
  }
  function effective(sub){
    return sub?.expires>new Date()?sub.plan:'Free'
  }
  const ongoing=sub=>sub?.provider&&!closed.includes(sub.status)
  async function aiPolicy(owner,policy){
    const plan=effective(await latest(owner))
    return {globalAI:plan==='Free',limits:aiLimits((await catalog())[plan],policy)}
  }
  async function limits(owner,q=sql){
    return (await catalog(q))[effective(await latest(owner,q))]
  }
  async function capacity(owner,kind,q){
    const cap=await limits(owner,q)
    const used=(await q(kind==='businesses'?
      'SELECT 1+count(*) AS n FROM cv_businesses WHERE owner=$1 AND NOT original':
      'SELECT count(*) AS n FROM cv_members m JOIN cv_businesses b ON b.id=m.business WHERE b.owner=$1',owner)).rows[0].n
    check(Number(used)<cap[kind],409,'Plan limit reached for '+kind+'. Review Billing and usage.')
  }
  function aiLimits(cap,policy={}){
    return {text:policy?.blockChat?0:Math.min(cap.text,policy?.text??cap.text),images:policy?.blockImages?0:Math.min(cap.images,policy?.images??cap.images)}
  }
  async function summary(owner,admin=false){
    const sub=await latest(owner)
    const plan=effective(sub)
    const usage=await one(`SELECT access_policy,
      (SELECT coalesce(sum(bytes),0) FROM cv_images WHERE owner=$1) AS bytes,
      (SELECT 1+count(*) FROM cv_businesses WHERE owner=$1 AND NOT original) AS businesses,
      (SELECT count(*) FROM cv_members m JOIN cv_businesses b ON b.id=m.business WHERE b.owner=$1) AS seats
      FROM cv_users WHERE id=$1`,owner)
    check(usage,404,'Account unavailable.')
    const [text,images]=await redis.mGet(['cv:ai:'+owner+':text','cv:ai:'+owner+':images'])
    const payments=(await sql(`SELECT p.payment,p.invoice,p.amount,p.paid,s.plan,s.cycle,r.config->>'status' AS refund FROM cv_payments p
      LEFT JOIN cv_pricing r ON r.kind='refund' AND r.code=p.payment
      JOIN cv_subscriptions s ON p.subscription=s.id WHERE s.owner=$1 ORDER BY paid DESC`,owner)).rows
    const history=(await sql('SELECT plan,cycle,created,status,expires FROM cv_subscriptions WHERE owner=$1 ORDER BY id DESC LIMIT 20',owner)).rows
    const prices={},offers={},all=await catalog(),overrides=await rates(owner)
    const plans=Object.fromEntries(Object.entries(all).filter(([,v])=>v.active!==false))
    for(const [name,v] of Object.entries(plans))for(const c of cycles)offers[name+c]=overrides[name+c]??v[c]
    const {configured,price,mode,customer}=await currentGateway(owner)
    const active=await service('Razorpay')
    const checkout=configured&&active
    if(!admin&&checkout)await Promise.all(Object.keys(plans).slice(1).flatMap(p=>cycles.map(async c=>{
      const remote=await price(p,c).catch(()=>null)
      if(!offers[p+c]||offers[p+c]===remote)prices[p+c]=remote
    })))
    const usageAI=(await sql("SELECT kind,provider,count(*) AS count,sum(paise) AS total FROM cv_ai_usage WHERE owner=$1 AND created>=date_trunc('month',now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' GROUP BY kind,provider ORDER BY kind,provider",owner)).rows
    const trialUsed=!!await one("SELECT 1 FROM cv_pricing WHERE kind='trial' AND code=$1",String(owner))
    const request=(await one("SELECT config FROM cv_pricing WHERE kind='change' AND code=$1",String(owner)))?.config
    return {trialUsed,request,discounts:await discounts(sql),offers,overrides:admin?overrides:undefined,usageAI,plan,plans,prices,history,payments,customerMode:active&&customer?customer.CUSTOMER_KEY_ID.split('_')[1]:null,mode:checkout?mode:'manual',
      limits:{...all[plan],...aiLimits(all[plan],usage.access_policy)},
      used:{text:Number(text),images:Number(images),businesses:Number(usage.businesses),seats:Number(usage.seats),storage:Number(usage.bytes)/1048576},
      subscription:sub&&{plan:sub.plan,cycle:sub.cycle,status:!sub.provider&&sub.plan!=='Free'&&plan==='Free'?'expired':sub.status,
        expires:sub.expires,renews:sub.stopping?null:sub.renews,stopping:sub.stopping,managed:!!ongoing(sub),
        checkout:!admin&&checkout&&sub.status==='created'&&hosted(sub.checkout)?sub.checkout:null}}
  }
  async function manage(owner,input,admin){
    const {action,plan,cycle}=input
    if(action==='summary')return summary(owner,!!admin)
    if(action==='link'&&!admin){
      const {customer}=await currentGateway(owner)
      check(customer&&await service('Razorpay'),503,'Customer links are disabled.')
      check(Number.isSafeInteger(input.amount)&&input.amount>=100&&input.amount<=100000000,400,'Invalid link amount.')
      const account=gateway({RAZORPAY_KEY_ID:customer.CUSTOMER_KEY_ID,RAZORPAY_KEY_SECRET:customer.CUSTOMER_KEY_SECRET,RAZORPAY_WEBHOOK_SECRET:customer.CUSTOMER_WEBHOOK_SECRET,RAZORPAY_MODE:customer.CUSTOMER_KEY_ID.split('_')[1]})
      const link=await account.api('payment_links',{amount:input.amount,currency:'INR',description:'Customer payment',notify:{sms:false,email:false}})
      check(hosted(link.short_url)&&link.amount===input.amount&&link.currency==='INR',502,'Invalid link response.')
      await sql('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',owner,'Customer payment link created')
      return {url:link.short_url}
    }
    if(action==='invoice'){
      const row=await one('SELECT s.owner,s.gateway,p.invoice FROM cv_payments p JOIN cv_subscriptions s ON s.id=p.subscription WHERE s.owner=$1 AND p.payment=$2',owner,String(input.payment))
      check(/^inv_[a-zA-Z0-9]+$/.test(row?.invoice||''),404,'Invoice unavailable.')
      const invoice=await original(row).api('invoices/'+row.invoice)
      check(invoice.id===row.invoice&&hosted(invoice.short_url),404,'Invoice link unavailable.')
      return {url:invoice.short_url}
    }
    return locked(owner,async(current,q)=>{
      check(current,404,'Account unavailable.')
      const sub=await latest(owner,q)
      const log=async event=>{
        await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',owner,event)
        if(admin)await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',admin,'Account '+owner+' · '+event)
      }
      if(action==='refund'&&!admin){
        const payment=(await q('SELECT p.amount FROM cv_payments p JOIN cv_subscriptions s ON s.id=p.subscription WHERE s.owner=$1 AND p.payment=$2',owner,String(input.payment))).rows[0]
        check(payment,404,'Payment unavailable.')
        check(!(await q("SELECT 1 FROM cv_pricing WHERE kind='refund' AND code=$1",String(input.payment))).rowCount,409,'Refund already requested.')
        return save(q,'refund',String(input.payment),{owner:String(owner),amount:payment.amount,created:Date.now(),status:'Pending'},owner)
      }
      if(action==='cancel'){
        check(ongoing(sub)&&!sub.stopping,409,'No recurring subscription to cancel.')
        const defer=sub.status==='active'
        const result=await original(sub).api('subscriptions/'+sub.provider+'/cancel',{cancel_at_cycle_end:defer})
        check(result.id===sub.provider,502,'Cancellation not confirmed.')
        await q('UPDATE cv_subscriptions SET stopping=true,renews=NULL,status=$2,checkout=NULL WHERE id=$1',sub.id,result.status)
        await notifications.add(q,owner,'Subscriptions','Cancellation requested',sub.plan+' · renewal stopped')
        await log('Subscription cancellation requested · '+sub.plan)
        return {ok:true}
      }
      const all=await catalog(q)
      const overrides=await rates(owner,q)
      if(admin&&action==='override'){
        check(valid(plan)&&all[plan]&&plan!=='Free'&&cycles.includes(cycle),400,'Choose a paid plan.')
        if(input.amount==='')delete overrides[plan+cycle]
        else overrides[plan+cycle]=rupees(input.amount)
        return save(q,'seller',String(owner),overrides,admin)
      }
      check(!ongoing(sub),409,'End the Razorpay subscription before changing plans.')
      check(valid(plan)&&all[plan]&&all[plan].active!==false&&cycles.includes(cycle),400,'Choose a valid plan and cycle.')
      let due=overrides[plan+cycle]??all[plan][cycle]
      const automatic=(await discounts(q))[plan]
      if(action==='request'&&!admin){
        check(plan!=='Free'&&due,409,'No published price.')
        const amount=Math.round(due*(100-(automatic?.percent||0))/100)
        check(input.amount===amount,409,'Price changed. Refresh billing.')
        return save(q,'change',String(owner),{owner:String(owner),plan,cycle,amount,created:Date.now(),status:'Pending'},owner)
      }
      const start=!admin&&action==='startTrial'&&all[plan].trialDays>0
      const leave=!admin&&action==='downgrade'&&plan==='Free'&&effective(sub)!=='Free'
      if(admin||start||leave){
        const trial=start||action==='trial',paid=action==='payment'
        if(start)input.days=all[plan].trialDays
        if(trial){
          check(plan!=='Free'&&effective(sub)==='Free'&&Number.isInteger(input.days)&&input.days>=1&&input.days<=90,400,'Choose 1–90 trial days for a Free seller.')
          check(!(await q("SELECT 1 FROM cv_pricing WHERE kind='trial' AND code=$1",String(owner))).rowCount,409,'Trial already used.')
          await save(q,'trial',String(owner),{plan},admin||owner)
        }
        if(paid){
          check(due&&typeof input.reference==='string'&&/^[A-Za-z0-9_-]{3,60}$/.test(input.reference),400,'Publish a price or set an override and enter a payment reference.')
          if(!input.coupon&&automatic)input.coupon=automatic.code
          if(input.coupon){
            const discount=(await catalog(q,'coupon'))[input.coupon]
            check(discount?.active&&discount.plan===plan&&discount.until>Date.now(),400,'Invalid or expired coupon.')
            due=Math.round(due*(100-discount.percent)/100)
          }
          check(rupees(input.amount)===due,409,'Expected payment ₹'+(due/100).toFixed(2))
        }
        check(leave||trial||paid||action==='grant'||action==='renew',400,'Choose a subscription action.')
        const renew=action==='renew'||(paid&&sub?.plan===plan&&sub.cycle===cycle&&!sub.provider)
        check(!renew||(sub?.plan===plan&&sub?.cycle===cycle&&!sub.provider&&plan!=='Free'),409,'Select the current manual plan and cycle to extend.')
        const end=trial?new Date(Date.now()+input.days*86400000):plan==='Free'?null:nextPeriod(renew&&sub.expires>new Date()?sub.expires:new Date(),cycle)
        if(sub&&!sub.provider)await q("UPDATE cv_subscriptions SET status='replaced' WHERE id=$1",sub.id)
        const term=await q('INSERT INTO cv_subscriptions(owner,plan,cycle,status,expires,price) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',owner,plan,cycle,trial?'trial':'manual',end,paid?due:null)
        if(paid){
          const receipt='manual_'+input.reference
          const result=await q('INSERT INTO cv_payments(subscription,payment,amount,paid) VALUES($1,$2,$3,now()) ON CONFLICT DO NOTHING',term.rows[0].id,receipt,due)
          check(result.rowCount,409,'Payment reference already recorded.')
          await notifications.add(q,owner,'Payments','Payment recorded',plan+' · ₹'+(due/100).toFixed(2))
          await log('Payment · '+receipt+' · ₹'+due/100+(input.coupon?' · '+input.coupon:''))
        }
        await notifications.add(q,owner,'Subscriptions','Subscription updated',plan==='Free'?'Your account is now on Free.':plan+' · '+cycle+' · ends '+end.toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'}))
        await log('Manual subscription · '+action+' · '+plan+' · '+cycle)
        return {ok:true}
      }
      check(action==='subscribe'&&plan!=='Free'&&effective(sub)==='Free',409,'Wait until the current term ends before subscribing.')
      check(await service('Razorpay',q),503,'New checkout is disabled.')
      const {price,api,planId,custom}=await currentGateway(owner,q)
      check(api,503,'New checkout is disabled.')
      const amount=await price(plan,cycle,true)
      check(amount&&(!due||amount===due)&&amount===input.amount,409,'Checkout unavailable or price changed. Refresh billing.')
      const remote=planId(plan,cycle)
      const s=await api('subscriptions',{plan_id:remote,total_count:cycle==='monthly'?120:10,quantity:1,customer_notify:true,expire_by:Math.floor(Date.now()/1000)+86400})
      check(/^sub_[a-zA-Z0-9]+$/.test(s.id)&&s.plan_id===remote&&hosted(s.short_url),502,'Invalid checkout response.')
      await q("INSERT INTO cv_subscriptions(owner,plan,cycle,status,provider,price,remote_plan,checkout,gateway) VALUES($1,$2,$3,'created',$4,$5,$6,$7,$8)",owner,plan,cycle,s.id,amount,remote,s.short_url,custom?vault.seal(owner,'subscription',custom):null)
      await log('Checkout created · '+plan+' · '+cycle)
      return {url:s.short_url}
    })
  }

  async function webhook(req){
    const raw=await body(req,262144,true)
    let e
    try{e=JSON.parse(raw)}catch{check(false,400,'Invalid payload.')}
    const s=e?.payload?.subscription?.entity,p=e?.payload?.payment?.entity
    const row=typeof s?.id==='string'?await one('SELECT owner,gateway FROM cv_subscriptions WHERE provider=$1',s.id):null
    const {ready,hook}=row?original(row):platform
    check(ready,503,'Billing unavailable.')
    const sig=req.headers['x-razorpay-signature']||''
    check(/^[a-f0-9]{64}$/.test(sig)&&timingSafeEqual(Buffer.from(sig,'hex'),createHmac('sha256',hook).update(raw).digest()),403,'Invalid webhook signature.')
    if(!s||!String(e.event).startsWith('subscription.'))return {ok:true}
    if(!row)return {ok:true}
    await locked(row.owner,async(_,q)=>{
      const sub=(await q('SELECT * FROM cv_subscriptions WHERE provider=$1',s.id)).rows[0]
      check(s.plan_id===sub.remote_plan&&Number.isSafeInteger(e.created_at),400,'Mismatched subscription.')
      if(['subscription.pending','subscription.halted'].includes(e.event)){
        await notifications.add(q,row.owner,'Payments','Payment failed',sub.plan+' · Review your payment method in Razorpay.','failure:'+sub.id+':'+(p?.id||e.created_at))
      }
      if(e.event==='subscription.charged'){
        check(p?.status==='captured'&&p.currency==='INR'&&p.amount===sub.price&&p.id&&Number.isSafeInteger(s.current_end)&&Number.isSafeInteger(p.created_at),400,'Unverified charge.')
        const added=await q('INSERT INTO cv_payments(subscription,payment,invoice,amount,paid) VALUES($1,$2,$3,$4,to_timestamp($5)) ON CONFLICT DO NOTHING',sub.id,p.id,p.invoice_id,p.amount,p.created_at)
        if(added.rowCount){
          await notifications.add(q,row.owner,'Payments','Payment received',sub.plan+' · ₹'+(p.amount/100).toFixed(2)+' · '+sub.cycle)
          await q('UPDATE cv_subscriptions SET expires=greatest(expires,to_timestamp($2)),checkout=NULL WHERE id=$1',sub.id,s.current_end)
          await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',row.owner,'Payment captured · '+sub.plan+' · '+sub.cycle)
        }
      }
      if(!closed.includes(sub.status)&&e.created_at>=Number(sub.last_event)){
        await q('UPDATE cv_subscriptions SET status=$2,last_event=$3,renews=to_timestamp($4) WHERE id=$1',sub.id,s.status,e.created_at,closed.includes(s.status)?null:s.charge_at||null)
      }
    })
    return {ok:true}
  }
  return {allowed,catalog,pricing,plans,configured:platform.configured,mode:platform.ready?platform.mode:null,limits,aiPolicy,aiLimits,capacity,summary,manage,webhook}
}
