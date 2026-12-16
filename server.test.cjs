const {createApp}=require('./server.cjs')
const assert=require('node:assert/strict')
const test=require('node:test')
const fs=require('node:fs')
const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'comvayu-'))
const file=dir+'/images'
if(!process.env.TEST_DATABASE_URL?.endsWith('/comvayu_test') || !process.env.TEST_REDIS_URL)throw Error('Use isolated test services')
process.env.DATABASE_URL=process.env.TEST_DATABASE_URL
process.env.REDIS_URL=process.env.TEST_REDIS_URL
let server,url
async function start(){
  server=await createApp(file,'invite')
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  url='http://127.0.0.1:'+server.address().port
}
const stop=()=>new Promise(ok=>server.close(ok))
async function call(path,status,cookie='',method='GET',payload,extra={}){
 const response=await fetch(url+path,{method,headers:{cookie,'X-Comvayu':'1',...extra},body:Buffer.isBuffer(payload)?payload:JSON.stringify(payload)})
 assert.equal(response.status,status,path)
 return response
}
test('inventory and order transitions alert once per status change',()=>{
 const {changes}=require('./notifications.cjs')
 const entry={id:'one',product:'sku',type:'Count',units:2,at:new Date().toISOString(),note:''}
 const plain={1:[{id:'sku',Product:'Sample'}],stock:[entry],orders:[{Marketplace:'Amazon','Order ID':'a',SKU:'abc',Status:'Pending'}]}
 const low={...plain,stock:[entry,{...entry,id:'two',type:'Set threshold'}]}
 const empty={...low,stock:[...low.stock,{...entry,id:'three',type:'Ship'}],orders:[{...plain.orders[0],Status:'Cancelled'}]}
 assert.deepEqual(changes(null,plain).map(x=>x.title),['New order'])
 assert.deepEqual(changes(plain,low).map(x=>x.title),['Low stock'])
 assert.deepEqual(changes(low,empty).map(x=>x.title),['Out of stock','Order cancelled'])
 assert.deepEqual(changes(empty,empty),[])
})
test('private cloud storage survives restart and separates accounts',async t=>{
 const mail=[]
 process.env.RESEND_API_KEY='fake-key'
 process.env.COMVAYU_EMAIL_FROM='test@example.invalid'
 const realFetch=global.fetch
 Object.assign(process.env,{RAZORPAY_KEY_ID:'rzp_test_mock',RAZORPAY_KEY_SECRET:'mock',RAZORPAY_MODE:'test',RAZORPAY_WEBHOOK_SECRET:'mock-hook',RAZORPAY_PLAN_PRO_YEARLY:'plan_mock'})
 global.fetch=async(url,options)=>{
   if(url==='https://api.resend.com/emails'){
     mail.push(JSON.parse(options.body))
     return Response.json({id:'mock'})
   }
   if(url.endsWith('/plans/plan_mock'))return Response.json({id:'plan_mock',period:'yearly',interval:1,item:{amount:50000,currency:'INR'}})
   if(url.endsWith('/subscriptions')){
     assert.equal(JSON.parse(options.body).total_count,10)
     return Response.json({id:'sub_mock',short_url:'https://rzp.io/test',plan_id:'plan_mock'})
   }
   if(url.endsWith('/subscriptions/sub_mock/cancel'))return Response.json({id:'sub_mock',status:'active'})
   if(url.endsWith('/invoices/inv_mock'))return Response.json({id:'inv_mock',short_url:'https://rzp.io/invoice'})
   throw Error('Unexpected provider endpoint')
 }
 try{await start()}finally{
   global.fetch=realFetch
   delete process.env.RAZORPAY_MODE
   delete process.env.RESEND_API_KEY
   delete process.env.COMVAYU_EMAIL_FROM
 }
 t.after(async()=>{if(server.listening)await stop();fs.rmSync(dir,{recursive:true})})
 await call('/health',200)
 const login={name:'a'+Date.now(),password:'test-password-long',invite:'invite'}
 assert.match(await (await call('/',200)).text(),/Welcome back/)
 await call('/api/workspace',401)
 await call('/api/ai',401)
 await call('/api/ai',401,'','POST',{})
 await call('/server.cjs',401)
 await call('/api/signup',403,'','POST',{...login,invite:'wrong'})
 await call('/api/signup',403,'','POST',login,{origin:'https://example.invalid'})
 const signup=await call('/api/signup',200,'','POST',login)
 const header=signup.headers.get('set-cookie')
 for(const k of ['HttpOnly','SameSite=Strict','Secure'])assert.ok(header.includes(k))
 const a=header.split(';')[0]
 assert.match(await (await call('/',200,a)).text(),/cloud.js/)
 const inbox=async cookie=>(await call('/api/notifications',200,cookie)).json()
 const update=(cookie,payload,status=200)=>call('/api/notifications',status,cookie,'POST',payload)
 await update(a,{action:'code',email:'seller@example.invalid'})
 assert.equal(mail.length,1)
 await update(a,{action:'verify',code:mail[0].text.match(/[0-9]{6}/)[0]})
 await update(a,{action:'preferences',topics:['Orders']})
 assert.deepEqual((await inbox(a)).preferences.topics,['Orders'])
 const state=await (await call('/api/workspace',200,a)).json()
 await call('/api/ai',200,a)
 await call('/api/ai',409,a,'POST',{})
 await call('/api/ai',400,a,'POST',{task:'invalid',input:'x'},{'If-Match':state.revision})
 const data={1:[{id:'p1',Product:'Cotton',SKU:'1'}],2:[],3:[],4:[],6:[],7:[],history:[]}
 const opening={id:'m1',product:'p1',type:'Count',units:4,note:'',at:new Date().toISOString()}
 data.stock=[opening]
 data.suppliers=[{id:'s1',name:'Supplier',contact:'',terms:''}]
 data.purchases=[{id:'po1',number:'PO1',supplier:'s1',date:'2026-01-01',due:'',closed:false,lines:[{product:'p1',units:3,price:'10'}]}]
 await call('/api/workspace',400,a,'PUT',{...state,data:{...data,stock:[opening,{...opening,id:'m3',type:'Receive',purchase:'po1',delivery:'R1'}]}})
 await call('/api/workspace',400,a,'PUT',{...state,data:{...data,ads:[{Clicks:'-1'}]}})
 await call('/api/workspace',400,a,'PUT',{...state,data:{...data,settlements:[{key:'missing'}]}})
 for(const bad of [{type:'Reserve',units:5},{type:'Release',units:1},{units:-1},{units:1.5},{product:'missing'},{type:'Unknown'},{id:'m1'}]){
   await call('/api/workspace',400,a,'PUT',{...state,data:{...data,stock:[opening,{...opening,id:'m2',...bad}]}})
 }
 data.orders=[{'Order ID':'ORD-1',SKU:'1',Date:'2026-01-01',Marketplace:'Meesho',Quantity:'2','Unit price':'24',Status:'Pending'}]
 await call('/api/workspace',400,a,'PUT',{...state,data:{...data,orders:[...data.orders,...data.orders]}})
 await call('/api/workspace',400,a,'PUT',{...state,data:{}})
 await call('/api/images',415,a,'POST',Buffer.from('<svg/>'))
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
 const image=await (await call('/api/images',200,a,'POST',png,{'If-Match':state.revision})).json()
 await call('/api/workspace',200,a,'PUT',{...state,data})
 await call('/api/workspace',409,a,'PUT',{...state,data})
 const savedStock=await (await call('/api/workspace',200,a)).json()
 await call('/api/workspace',409,a,'PUT',{revision:savedStock.revision,data:{...data,purchases:[]}})
 await call('/api/workspace',409,a,'PUT',{revision:savedStock.revision,data:{...data,stock:[]}})
 await call('/api/workspace',409,a,'PUT',{revision:savedStock.revision,data:{...data,stock:[{...opening,units:9}]}})
 const b=(await call('/api/signup',200,'','POST',{...login,name:'b'+Date.now()})).headers.get('set-cookie').split(';')[0]
 assert.equal((await (await call('/api/workspace',200,b)).json()).data,null)
 assert.deepEqual(await (await call('/api/images',200,b)).json(),[])
 await call(image.url,404,b)
 await call(image.url,401)
 await call('/api/workspace',409,b,'PUT',{...state,data})
 await call('/api/workspace',400,a,'PUT',{revision:savedStock.revision,data:{...data,customReports:[{name:'Invalid'}]}})
 const firstNotice=(await inbox(a)).items.find(n=>n.title==='New order')
 assert.ok(firstNotice)
 await update(b,{action:'seen',target:firstNotice.id,seen:true},404)
 await update(a,{action:'seen',target:firstNotice.id,seen:true})
 assert.equal((await inbox(a)).unread,0)
 await update(a,{action:'seen',target:firstNotice.id,seen:false})
 assert.equal((await inbox(a)).unread,1)
 await update(a,{action:'all'})
 assert.equal((await inbox(a)).unread,0)
 const team=(cookie,payload,status=200)=>call('/api/businesses',status,cookie,'POST',payload).then(r=>r.json())
 const employee=(await (await call('/api/workspace',200,b)).json()).name
 const home=(await (await call('/api/businesses',200,a)).json()).businesses[0]
 const {id:business}=await team(a,{action:'create',name:'Studio 2'})
 await team(a,{action:'create',name:'Too many'},409)
 await call('/api/billing',409,a,'POST',{action:'grant',plan:'Pro',cycle:'monthly'})
 const scope={'X-Business':business}
 const work=(cookie,status=200)=>call('/api/workspace',status,cookie,'GET',undefined,scope).then(r=>r.json())
 const newSpace=await work(a)
 assert.equal(newSpace.data,null)
 await work(b,403)
 const invite={action:'invite',name:employee,business,role:'Viewer'}
 await team(a,invite)
 assert.ok((await inbox(b)).items.some(n=>n.title==='Business invitation'))
 await work(b,403)
 await team(b,{action:'accept',business})
 await call('/api/branding',403,b,'POST',{action:'reset'},scope)
 assert.equal((await work(b)).business.role,'Viewer')
 await team(b,{...invite,action:'role',role:'Editor'},403)
 await call('/api/workspace',403,b,'PUT',{revision:newSpace.revision,data},scope)
 await call('/api/ai',403,b,'POST',{},scope)
 await call('/api/images',403,b,'POST',png,scope)
 await team(a,{...invite,action:'role',role:'Editor'})
 const teamData={1:[{id:'team',Product:'Team product',SKU:'2'}],2:[],3:[],4:[],6:[],7:[],history:[]}
 const teamSave=await (await call('/api/workspace',200,b,'PUT',{revision:newSpace.revision,data:teamData},scope)).json()
 assert.deepEqual((await work(a)).data,teamData)
 await call('/api/workspace',409,a,'PUT',{revision:newSpace.revision,data},scope)
 const photo=await (await call('/api/images',200,b,'POST',png,{...scope,'If-Match':teamSave.revision})).json()
 await call(photo.url,404,a)
 await call(photo.url+'?business='+business,200,b)
 await call(image.url,404,b,'GET',undefined,scope)
 await team(a,{...invite,action:'remove'})
 await work(b,403)
 await call(photo.url+'?business='+business,403,b)
 await team(a,{...invite,business:home.id})
 await team(b,{action:'accept',business:home.id})
 assert.deepEqual((await (await call('/api/workspace',200,b,'GET',undefined,{'X-Business':home.id})).json()).data,data)
 {
 await team(a,invite)
 const reserve='reserve'+Date.now()
 await call('/api/signup',200,'','POST',{...login,name:reserve})
 await team(a,{...invite,name:reserve},409)
 const subscribe={action:'subscribe',cycle:'yearly',plan:'Pro',amount:50000}
 const bill=async()=> (await call('/api/billing',200,a)).json()
 await call('/api/billing',409,a,'POST',{...subscribe,amount:1})
 await call('/api/billing',200,a,'POST',subscribe)
 await call('/api/billing',409,a,'POST',subscribe)
 assert.equal((await bill()).plan,'Free')
 const stamp=Math.floor(Date.now()/1000)
 const charge={event:'subscription.charged',created_at:stamp,payload:{
   subscription:{entity:{id:'sub_mock',plan_id:'plan_mock',status:'active',current_end:stamp+86400,charge_at:stamp+86400}},
   payment:{entity:{id:'pay_mock',created_at:stamp,amount:50000,currency:'INR',status:'captured',invoice_id:'inv_mock'}}}}
 const hook=async(status,secret='mock-hook')=>call('/api/razorpay/webhook',status,'','POST',charge,{'X-Razorpay-Signature':require('node:crypto').createHmac('sha256',secret).update(JSON.stringify(charge)).digest('hex')})
 await hook(403,'bad')
 charge.payload.payment.entity.amount=2
 await hook(400)
 charge.payload.payment.entity.amount=50000
 await hook(200)
 await hook(200)
 assert.equal((await bill()).plan,'Pro')
 assert.equal((await bill()).payments.length,1)
 assert.equal((await inbox(a)).items.filter(n=>n.title==='Payment received').length,1)
 charge.event='subscription.pending'
 await hook(200)
 assert.ok((await inbox(a)).items.some(n=>n.title==='Payment failed'))
 charge.event='subscription.charged'
 assert.equal((await bill()).limits.text,150)
 await team(a,{...invite,name:reserve})
 const firstEnd=(await bill()).subscription.expires
 charge.created_at+=86400
 charge.payload.subscription.entity.current_end+=86400
 charge.payload.payment.entity.id='pay_renewed'
 charge.payload.payment.entity.invoice_id='inv_renewed'
 await hook(200)
 assert.equal((await bill()).payments.length,2)
 assert.ok((await bill()).subscription.expires>firstEnd)
 const invoice={action:'invoice',payment:'pay_mock'}
 await call('/api/billing',404,b,'POST',invoice)
 await call('/api/billing',200,a,'POST',invoice)
 await call('/api/billing',200,a,'POST',{action:'cancel'})
 assert.ok((await bill()).subscription.stopping)
 }
 await call('/api/logout',200,a,'POST')
 await call('/api/workspace',401,a)
 await stop()
 await start()
 await call('/api/login',401,'','POST',{...login,password:'wrong-password-1'})
 const c=(await call('/api/login',200,'','POST',login)).headers.get('set-cookie').split(';')[0]
 assert.deepEqual((await (await call('/api/workspace',200,c)).json()).data,data)
 assert.deepEqual(Buffer.from(await (await call(image.url,200,c)).arrayBuffer()),png)
 const revision=(await (await call('/api/workspace',200,c)).json()).revision
 data[1][0]['Image link']=image.url
 const saved=await (await call('/api/workspace',200,c,'PUT',{data,revision})).json()
 await call(image.url,409,c,'DELETE',undefined,{'If-Match':saved.revision})
 delete data[1][0]['Image link']
 const cleared=await (await call('/api/workspace',200,c,'PUT',{data,revision:saved.revision})).json()
 await call(image.url,200,c,'DELETE',undefined,{'If-Match':cleared.revision})
 await call(image.url,404,c)

 await stop()
 process.env.MARKETPLACE_OWNER_ID=state.marketplaces.owner
 const secret=process.env.MEESHO_BRIDGE_SECRET='t'.repeat(32)
 await start()
 const payload={orders:[{id:'M1',sku:'TEST',date:'2026-12-12',quantity:1,unitPrice:42,status:'Delivered'}]}
 const stamp=String(Math.floor(Date.now()/1000))
 const signature=require('node:crypto').createHmac('sha256',secret).update(stamp+'.'+JSON.stringify(payload)).digest('hex')
 const headers={'x-timestamp':stamp,'x-signature':signature}
 await call('/api/partners/meesho',400,'','POST',payload)
 await call('/api/partners/meesho',200,'','POST',payload,headers)
 await call('/api/partners/meesho',409,'','POST',payload,headers)
 const synced=await (await call('/api/workspace',200,c)).json()
 assert.ok(synced.data.orders.some(x=>x['Order ID']==='M1'))
 assert.equal((await (await call('/api/workspace',200,c)).json()).revision,synced.revision)
 const {events:activity}=await (await call('/api/activity',200,c)).json()
 assert.ok(activity.some(x=>x.event==='Sign-in failed'))
 assert.ok(activity.some(x=>x.event==='Private image uploaded'))
 assert.ok(activity.some(x=>x.event.includes('inventory')))
 assert.ok(!JSON.stringify(activity).includes(login.password))
 assert.ok(!(await (await call('/api/activity',200,b)).json()).events.some(x=>x.event==='Private image uploaded'))
 const second=(await call('/api/login',200,'','POST',login)).headers.get('set-cookie').split(';')[0]
 await call('/api/security/revoke',403,c,'POST',{current:'incorrect-pass-123'})
 await call('/api/security/revoke',200,c,'POST',{current:login.password})
 await call('/api/workspace',401,c)
 await call('/api/activity',401,second)
 const third=(await call('/api/login',200,'','POST',login)).headers.get('set-cookie').split(';')[0]
 const next='updated-test-password-4321'
 await call('/api/security/password',200,third,'POST',{current:login.password,next})
 await call('/api/workspace',401,third)
 await call('/api/login',401,'','POST',login)
 const fresh=(await call('/api/login',200,'','POST',{...login,password:next})).headers.get('set-cookie').split(';')[0]
 const recoveryKey=await (await call('/api/integrations',200,fresh,'POST',{action:'create',label:'Restore test',permissions:['inventory:read'],days:7})).json()
 assert.ok(recoveryKey.secret)
 const upload=await (await call('/api/images',200,fresh,'POST',png,{'If-Match':synced.revision})).json()
 const {Pool}=require('pg')
 const backup=require('./backup.cjs')
 const source=new Pool({connectionString:process.env.TEST_DATABASE_URL})
 await source.query("UPDATE cv_subscriptions SET expires=now()-interval '1 hour' WHERE provider='sub_mock'")
 assert.equal((await (await call('/api/billing',200,fresh)).json()).plan,'Free')
 const photoId=upload.url.split('/').pop()
 await source.query('UPDATE cv_images SET bytes=$1 WHERE id=$2',[50*1048576,photoId])
 await call('/api/images',413,fresh,'POST',png,{'If-Match':synced.revision})
 await source.query('UPDATE cv_images SET bytes=$1 WHERE id=$2',[png.length,photoId])
 const sql=(q,...args)=>source.query(q,args)
 const alerts=await require('./notifications.cjs')({sql,one:async(...args)=>(await sql(...args)).rows[0],env:{RESEND_API_KEY:'fake',COMVAYU_EMAIL_FROM:'test@example.invalid'},transport:async(url,options)=>{mail.push(JSON.parse(options.body));return {ok:true}}})
 await alerts.remind()
 await alerts.remind()
 assert.equal((await inbox(fresh)).items.filter(n=>n.title==='Subscription term ended').length,1)
 await source.query("UPDATE cv_subscriptions SET expires=now()+interval '6 days',renews=now()+interval '6 days',stopping=false WHERE provider='sub_mock'")
 await alerts.remind()
 assert.ok((await inbox(fresh)).items.some(n=>n.title==='Upcoming renewal'))
 await source.query("UPDATE cv_subscriptions SET stopping=true WHERE provider='sub_mock'")
 await alerts.remind()
 assert.ok((await inbox(fresh)).items.some(n=>n.title==='Subscription expiring'))
 await alerts.deliver()
 assert.ok(mail.slice(1).some(m=>m.subject.includes('New order')))
 assert.ok(mail.slice(1).every(m=>m.subject.includes('New order')))
 const store=new Map()
 const adapter={list:async()=>[...store.keys()],get:async k=>store.get(k),put:async(k,v)=>store.set(k,v),remove:async k=>store.delete(k)}
 const recovery=new URL(process.env.TEST_DATABASE_URL)
 recovery.pathname='/cv_'+Date.now()+'_recovery'
 const destination=new Pool({connectionString:recovery.href})
 t.after(async()=>{await destination.end();await source.end()})
 const expired='comvayu/v1/1000000000000-00000000-0000-0000-0000-000000000000/manifest.json'
 store.set(expired,Buffer.from('expired'))
 const manifest=await backup.daily(source,file,adapter)
 assert.ok(!store.has(expired))
 const prefix=manifest.slice(0,-'manifest.json'.length)
 assert.equal(await backup.daily(source,file,adapter),manifest)
 await source.query('CREATE DATABASE '+recovery.pathname.slice(1))
 const target=dir+'/restored'
 await stop()
 process.env.DATABASE_URL=recovery.href
 const isolated=await createApp(target,'invite',false)
 await new Promise(ok=>isolated.listen(0,'127.0.0.1',ok))
 try{
   const original=store.get(prefix+'0.gz')
   store.set(prefix+'0.gz',Buffer.from('corrupted'))
   await assert.rejects(backup.restore(destination,target,adapter,prefix),/checksum/)
   store.set(prefix+'0.gz',original)
   await backup.restore(destination,target,adapter,prefix)
   const recovered=(await destination.query('SELECT workspace FROM cv_users WHERE name=$1',[login.name])).rows[0]
   assert.deepEqual(recovered.workspace,synced.data)
   assert.equal((await destination.query('SELECT id FROM cv_api_keys WHERE revoked IS NULL')).rowCount,0)
   assert.ok((await destination.query('SELECT id FROM cv_api_keys WHERE revoked IS NOT NULL')).rowCount)
   assert.ok((await destination.query('SELECT id FROM cv_notifications')).rowCount>0)
   assert.equal((await destination.query("SELECT count(*) AS n FROM cv_payments WHERE payment='pay_mock'")).rows[0].n,'1')
   assert.deepEqual((await destination.query('SELECT workspace FROM cv_businesses WHERE id=$1',[business])).rows[0].workspace,teamData)
   assert.equal((await destination.query('SELECT role FROM cv_members WHERE business=$1 AND accepted',[home.id])).rows[0].role,'Viewer')
   assert.deepEqual(fs.readFileSync(target+'/'+upload.url.split('/').pop()),png)
   assert.ok((await destination.query('SELECT id FROM cv_audit')).rowCount>0)
   await assert.rejects(backup.restore(destination,target,adapter,prefix),/empty/)
 }finally{await new Promise(ok=>isolated.close(ok))}


})
