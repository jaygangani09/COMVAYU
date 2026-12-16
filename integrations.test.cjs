const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {createApp}=require('./server.cjs')
const {Pool}=require('pg')
test('business API scopes, pagination, imports and key lifecycle',async t=>{
  if(!process.env.TEST_DATABASE_URL?.endsWith('/comvayu_test')||!process.env.TEST_REDIS_URL)throw Error('Test services required')
  process.env.DATABASE_URL=process.env.TEST_DATABASE_URL
  process.env.REDIS_URL=process.env.TEST_REDIS_URL
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'cv-integrations-'))
  const server=await createApp(dir,'ci-invite',false)
  const pool=new Pool({connectionString:process.env.DATABASE_URL})
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
  t.after(async()=>{await pool.end();await new Promise(ok=>server.close(ok));fs.rmSync(dir,{recursive:true})})
  const url='http://127.0.0.1:'+server.address().port
  async function call(path,status,headers={},payload,method=payload?'POST':'GET'){
    const response=await fetch(url+path,{method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)})
    assert.equal(response.status,status,path)
    return response
  }
  const employeeName='member'+Date.now()
  async function signup(name){
    const res=await call('/api/signup',200,{'X-Comvayu':'1'},{name,password:'temporary-password-123',invite:'ci-invite'})
    return {cookie:res.headers.get('set-cookie').split(';')[0],'X-Comvayu':'1'}
  }
  const owner=await signup('owner'+Date.now()),employee=await signup(employeeName)
  const base='/api/integrations',api='/api/v1/'
  const state=await (await call('/api/workspace',200,owner)).json()
  const data={1:[{id:'a',SKU:'A',Product:'Cup',Marketplace:'Amazon',Cost:'secret',Price:'90'},{id:'b',SKU:'B',Product:'Plate',Marketplace:'Amazon'}],2:[],3:[],4:[],6:[],7:[],history:[],stock:[{id:'first',product:'a',type:'Count',units:6,at:new Date().toISOString(),note:''}]}
  await call('/api/workspace',200,owner,{data,revision:state.revision},'PUT')
  const {id}=await (await call('/api/businesses',200,owner,{action:'create',name:'Extra'})).json()
  const scoped={...owner,'X-Business':id}
  await call('/api/businesses',200,owner,{action:'invite',name:employeeName,business:id,role:'Editor'})
  await call('/api/businesses',200,employee,{action:'accept',business:id})
  const create={action:'create',label:'Integration test',days:30,permissions:['products:read','inventory:read']}
  await call(base,403,{...employee,'X-Business':id},create)
  await call(base,400,owner,{...create,permissions:['admin']})
  const key=async(h,options)=>({Authorization:'Bearer '+(await (await call(base,200,h,options)).json()).secret})
  const read=await key(owner,create)
  const writer=await key(scoped,{...create,permissions:['orders:import','orders:read']})
  const mine=await (await call(base,200,owner)).json()
  assert.equal(mine.keys.length,1)
  assert.ok(!JSON.stringify(mine).includes('cv_live_'))
  await call(api+'products',401,owner)
  await call(api+'orders',403,read)
  await call(api+'products',403,writer)
  await call(api+'products?limit=101',400,read)
  const page=await (await call(api+'products?limit=1',200,{...read,'X-Business':id})).json()
  assert.equal(page.items[0].product,'Cup')
  assert.ok(!JSON.stringify(page).includes('secret'))
  assert.equal((await (await call(api+'products?offset='+page.nextOffset+'&version='+page.version,200,read)).json()).items[0].sku,'B')
  assert.equal((await (await call(api+'inventory',200,read)).json()).items[0].available,6)
  const line={orderId:'100',sku:'B',marketplace:'Shopify',quantity:'2',unitPrice:'4.25',date:'2026-11-21',status:'Pending'}
  const orders=api+'orders'
  const before=await (await call(orders,200,writer)).json()
  await call(orders,403,read,{items:[line]})
  await call(orders,400,writer,{items:[{...line,quantity:'0'}]})
  const imports=await Promise.all([1,2].map(async()=> (await (await call(orders,200,writer,{items:[line]})).json()).imported))
  assert.equal(imports[0]+imports[1],1)
  await call(orders+'?version='+before.version,409,writer)
  await call(orders,409,writer,{items:[{...line,orderId:'new'},{...line,status:'Delivered'}]})
  assert.deepEqual((await (await call(orders,200,writer)).json()).items,[line])
  assert.equal((await (await call('/api/workspace',200,scoped)).json()).data.orders.length,1)
  assert.ok(!(await (await call('/api/workspace',200,owner)).json()).data.orders)
  await pool.query("UPDATE cv_users SET access_policy=coalesce(access_policy,'{}') || '{\"suspended\":true}'::jsonb WHERE id=(SELECT owner FROM cv_businesses WHERE id=$1)",[id])
  await call(orders,403,writer)
  await pool.query("UPDATE cv_users SET access_policy=access_policy-'suspended' WHERE id=(SELECT owner FROM cv_businesses WHERE id=$1)",[id])
  await call(orders,200,writer)
  const limited=await key(owner,{...create,label:'Rate test'})
  for(let i=0;i<120;i++)await call(api+'products',200,limited)
  const throttled=await call(api+'products',429,limited)
  assert.equal(throttled.headers.get('retry-after'),'60')
  await call(base,404,scoped,{action:'revoke',id:mine.keys[0].id})
  await call(base,200,owner,{action:'revoke',id:mine.keys[0].id})
  await call(api+'inventory',401,read)
  await pool.query("UPDATE cv_api_keys SET expires=now()-interval '1 hour' WHERE business=$1",[id])
  await call(orders,401,writer)
  assert.ok((await (await call(api+'openapi.json',200)).json()).paths['/orders'].post)
})
test('Google Sheets refresh paginates, escapes formulas and does not write failed reads',()=>{
  const vm=require('node:vm')
  const values=[],properties=new Map([['COMVAYU_KEY','mock']])
  const sheet={getSheetId:()=>1,getLastRow:()=>0,getMaxRows:()=>50,getRange:()=>({setValues:rows=>values.push(rows)}),setFrozenRows(){}}
  let fail=false
  const context={PropertiesService:{getUserProperties:()=>({getProperty:k=>properties.get(k),setProperty:(k,v)=>properties.set(k,v)})},
    SpreadsheetApp:{getActiveSpreadsheet:()=>({getSheetByName:()=>null,insertSheet:()=>sheet})},Utilities:{sleep(){}},
    UrlFetchApp:{fetch(url,opt){
      assert.equal(opt.headers.Authorization,'Bearer mock')
      const next=url.includes('offset=1&version=abc')
      return {getResponseCode:()=>fail?409:200,getContentText:()=>JSON.stringify({version:'abc',items:[{product:next?'Plate':'=1+1'}],nextOffset:next?null:1})}
    }}}
  vm.runInNewContext(fs.readFileSync('sheets.gs','utf8'),context)
  context.refreshProducts()
  assert.equal(values[0][1][3],"'=1+1")
  assert.equal(values[0][2][3],'Plate')
  fail=true
  assert.throws(()=>context.refreshProducts(),/409/)
  assert.equal(values.length,1)
})
