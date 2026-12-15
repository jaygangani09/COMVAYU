const test=require('node:test')
const assert=require('node:assert/strict')
const {chromium}=require('playwright-core')
const {createApp}=require('./server.cjs')
const fs=require('node:fs')
test('admin separation, account permissions, invitations, maintenance and browser controls',async t=>{
  if(!process.env.TEST_DATABASE_URL?.endsWith('/comvayu_test')||!process.env.TEST_REDIS_URL)throw Error('Test services required')
  process.env.DATABASE_URL=process.env.TEST_DATABASE_URL
  process.env.REDIS_URL=process.env.TEST_REDIS_URL
  delete process.env.COMVAYU_ADMIN_USER
  delete process.env.COMVAYU_ADMIN_PASSWORD
  const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'admin-ci-'))
  let server,url
  async function start(){
    server=await createApp(dir,'invite',false)
    await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
    url='http://127.0.0.1:'+server.address().port
  }
  const stop=()=>new Promise(ok=>server.close(ok))
  t.after(async()=>{if(server?.listening)await stop();fs.rmSync(dir,{recursive:true})})
  async function call(path,expected,cookie='',payload){
    const r=await fetch(url+path,{method:payload?'POST':'GET',headers:{cookie,'X-Comvayu':'1'},body:payload?JSON.stringify(payload):undefined})
    assert.equal(r.status,expected,path)
    return r
  }
  const cookie=r=>r.headers.get('set-cookie').split(';')[0]
  const password='test-only-passphrase'
  const owner={name:'owner'+Date.now(),password,invite:'invite'}
  const seller={name:'seller'+Date.now(),password,invite:'invite'}
  await start()
  const normal=cookie(await call('/api/signup',200,'',owner))
  await call('/admin/login',403,'',owner)
  await stop()
  process.env.COMVAYU_ADMIN_USER=owner.name.toUpperCase()
  await start()
  await call('/admin/api/overview',401,normal)
  await call('/admin/app.js',401,normal)
  assert.ok(!(await (await call('/admin',200,normal)).text()).includes('Platform overview'))
  const admin=cookie(await call('/admin/login',200,'',owner))
  await call('/api/workspace',401,admin)
  const get=async()=>await (await call('/admin/api/overview',200,admin)).json()
  const state=await get()
  assert.equal(state.me.role,'Super Admin')
  assert.ok(!JSON.stringify(state).includes('digest'))
  const invite=await (await call('/admin/api/invite',200,admin,{name:seller.name})).json()
  seller.invite=invite.code
  const sc=cookie(await call('/api/signup',200,'',seller))
  await call('/api/signup',403,'',seller)
  await call('/admin/login',403,'',seller)
  await call('/admin/api/overview',401,sc)
  const target=(await get()).users.find(u=>u.name===seller.name).id
  const policy={target,role:'Auditor',suspended:false,plan:'Trial',text:0,images:0}
  await call('/admin/api/account',403,admin,{...policy,target:state.me.id})
  await call('/admin/api/account',200,admin,policy)
  await call('/api/workspace',401,sc)
  const audit=cookie(await call('/admin/login',200,'',seller))
  await call('/admin/api/overview',200,audit)
  await call('/admin/api/settings',403,audit,state.settings)
  const session=cookie(await call('/api/login',200,'',seller))
  const ai=await (await call('/api/ai',200,session)).json()
  assert.equal(ai.text,false)
  assert.equal(ai.image,false)
  const denied=await fetch(url+'/api/ai',{method:'POST',headers:{cookie:session,'X-Comvayu':'1','If-Match':(await (await call('/api/workspace',200,session)).json()).revision},body:JSON.stringify({task:'listing',input:'test'})})
  assert.equal(denied.status,403)
  await call('/admin/api/account',200,admin,{...policy,suspended:true})
  await call('/admin/api/overview',401,audit)
  await call('/api/login',403,'',seller)
  await call('/admin/api/account',200,admin,{...policy,role:'Seller'})
  await call('/api/login',200,'',seller)
  await call('/admin/api/settings',200,admin,{...state.settings,maintenance:true})
  await call('/',503,normal)
  await call('/health',200)
  await call('/admin/api/settings',200,admin,{...state.settings,registration:false})
  await call('/api/signup',403,'',{...seller,name:'paused',invite:'invite'})
  await call('/admin/api/settings',200,admin,state.settings)
  await call('/',200,normal)
  const browser=await chromium.launch({channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(7000)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await page.goto(url+'/admin')
  await page.getByLabel('Username').fill(owner.name)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await click('Sign in')
  await click('Users')
  await page.getByLabel('Search users').fill(seller.name)
  await click('Manage')
  await page.getByLabel('Suspend account').check()
  await click('Save access')
  await page.getByText('Suspended',{exact:true}).first().waitFor()
  await call('/api/login',403,'',seller)
  await click('Invite user')
  await page.getByLabel('New username').fill('next'+Date.now())
  await click('Create invitation')
  assert.equal((await page.getByLabel('Invitation code').inputValue()).length,32)
  await click('Done')
  await page.setViewportSize({width:390,height:840})
  for(const tab of ['Activity','System','Settings','Overview'])await click(tab)
  await click('Sign out')
  await page.getByText('Administrator sign-in').waitFor()
  await stop()
  const separate={name:'Vayu',password:'test-private-admin-password'}
  process.env.COMVAYU_ADMIN_USER=separate.name
  process.env.COMVAYU_ADMIN_PASSWORD=separate.password
  await start()
  await call('/api/login',401,'',separate)
  await call('/admin/login',403,'',owner)
  await call('/admin/login',403,'',{...separate,password})
  await page.goto(url+'/admin')
  await page.getByLabel('Username').fill('VAYU')
  await page.getByLabel('Password',{exact:true}).fill(separate.password)
  await click('Sign in')
  await page.getByText('vayu · Super Admin').waitFor()
  const separateCookie=cookie(await call('/admin/login',200,'',separate))
  await call('/api/workspace',401,separateCookie)
  await call('/api/login',200,'',owner)
  await stop()
  process.env.COMVAYU_ADMIN_USER=owner.name
  process.env.COMVAYU_ADMIN_PASSWORD='rotated-test-secret-value'
  await start()
  await call('/admin/api/overview',401,separateCookie)
  await call('/admin/login',403,'',owner)
  await call('/admin/login',200,'',{name:owner.name,password:process.env.COMVAYU_ADMIN_PASSWORD})
  await call('/api/login',200,'',owner)
  await stop()
  delete process.env.COMVAYU_ADMIN_PASSWORD
  await start()
  await call('/admin/login',403,'',owner)
  assert.deepEqual(errors,[])
})
