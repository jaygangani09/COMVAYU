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
test('private cloud storage survives restart and separates accounts',async t=>{
 await start()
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
})
