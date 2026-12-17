const http = require('node:http')
const purchasing=require('./purchases.js')
const campaigns=require('./campaigns.js')
const analytics=require('./analytics.js')
const finance=require('./finance.js')
const stockBalances=require('./inventory.js')
const ai=require('./ai.cjs')

const { randomBytes, scrypt, timingSafeEqual, createHash } = require('node:crypto')
const derive = require('node:util').promisify(scrypt)
const fs = require('node:fs')
const path = require('node:path')
const token = () => randomBytes(32).toString('hex')
const hash = s => createHash('sha256').update(s).digest()
const MB = 1024*1024
const lifetime = 12*3600
function check(condition, status, message) {
  if (!condition) throw Object.assign(new Error(message), {status})
}
function valid(data) {
  const groups=[1,2,3,4,6,7]
  if(!data || !Array.isArray(data.history) || !groups.every(n=>Array.isArray(data[n]) &&
    data[n].every(r=>r && typeof r==='object' && !Array.isArray(r))))return false
  try{stockBalances(data[1],data.stock)}catch{return false}
  if(data.orders!==undefined){
    if(!Array.isArray(data.orders))return false
    const seen=new Set()
    for(const r of data.orders){
      if(!r||!['Order ID','SKU','Date','Marketplace','Quantity','Unit price','Status'].every(k=>typeof r[k]==='string'&&r[k].length>0&&r[k].length<=1000))return false
      if(!['Meesho','Flipkart','Shopify','Amazon','Other'].includes(r.Marketplace)||!['Pending','Shipped','Delivered','Cancelled','Returned','RTO'].includes(r.Status))return false
      if(!/^\d{4}-\d{2}-\d{2}$/.test(r.Date)||!Number.isFinite(Date.parse(r.Date))||new Date(r.Date).toISOString().slice(0,10)!==r.Date||!/^\d{1,9}(\.\d{1,2})?$/.test(r['Unit price'])||!/^\d{1,5}$/.test(r.Quantity)||+r.Quantity<1)return false
      const key=JSON.stringify([r.Marketplace,r['Order ID'],r.SKU.trim().toLowerCase()])
      if(seen.has(key))return false
      seen.add(key)
    }
  }
  try{purchasing.read(data)}catch{return false}
  if(!analytics.validate(data.customReports))return false
  if(!campaigns.validate(data.ads))return false
  if(!finance.validate(data.orders||[],data.settlements))return false
  const ids=new Set(data[1].map(p=>p.id))
  return ids.size===data[1].length && data[1].every(p=>typeof p.id==='string' && /^[\w-]{1,80}$/.test(p.id)
    && typeof p.SKU==='string' && typeof p.Product==='string' && ['Title','Keyword'].every(k=>!p[k]||typeof p[k]==='string')) &&
    [2,3,4,6].every(n=>data[n].every(r=>ids.has(r['Product reference']))) &&
    data.history.every(h=>h && typeof h.day==='string' && Array.isArray(h.rows) && h.rows.every(r=>r && Number.isFinite(r.quality)))
}
async function body(req, limit, binary=false) {
  const chunks=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    check(size<=limit,413,'Upload too large')
    chunks.push(chunk)
  }
  const data=Buffer.concat(chunks)
  if(binary)return data
  try{return JSON.parse(data)}catch{check(false,400,'Invalid JSON')}
}
const {Pool}=require('pg')
const {createClient}=require('redis')
async function createApp(folder,invite,secure=true,lookup){
  if(!process.env.DATABASE_URL || !process.env.REDIS_URL)throw Error('DATABASE_URL and REDIS_URL required')
  fs.mkdirSync(folder,{recursive:true})
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6,connectionTimeoutMillis:5000,statement_timeout:10000})
  const redis=createClient({url:process.env.REDIS_URL,disableOfflineQueue:true})
  redis.on('error',()=>console.error('Redis connection interrupted'))
  pool.on('error',()=>console.error('Postgres connection interrupted'))
  const sql=(query,...params)=>pool.query(query,params)
  const one=async(...args)=>(await sql(...args)).rows[0]
  await redis.connect()
  await sql(`
    CREATE TABLE IF NOT EXISTS cv_users(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text UNIQUE NOT NULL, salt text NOT NULL,
      digest bytea NOT NULL, revision text NOT NULL, workspace jsonb);
    ALTER TABLE cv_users ADD COLUMN IF NOT EXISTS market_feed jsonb;
    CREATE TABLE IF NOT EXISTS cv_images(
      id text PRIMARY KEY, owner bigint NOT NULL REFERENCES cv_users(id), mime text NOT NULL,
      bytes integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS cv_image_owner ON cv_images(owner);
  `)
  await sql(`
    ALTER TABLE cv_users ADD COLUMN IF NOT EXISTS session_version bigint NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS cv_audit(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      owner bigint NOT NULL REFERENCES cv_users(id) ON DELETE CASCADE,
      event text NOT NULL,
      occurred timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS cv_audit_owner ON cv_audit(owner,id DESC);
    CREATE INDEX IF NOT EXISTS cv_audit_time ON cv_audit(occurred);
    CREATE OR REPLACE FUNCTION cv_log_change() RETURNS trigger LANGUAGE plpgsql AS $audit$
    DECLARE label text;
    BEGIN
      IF TG_TABLE_NAME='cv_images' THEN
        IF TG_OP='INSERT' THEN
          INSERT INTO cv_audit(owner,event) VALUES(NEW.owner,'Private image uploaded');
        ELSE
          INSERT INTO cv_audit(owner,event) VALUES(OLD.owner,'Private image deleted');
        END IF;
      ELSIF TG_OP='INSERT' THEN
        INSERT INTO cv_audit(owner,event) VALUES(NEW.id,'Account created');
      ELSIF NEW.session_version<>OLD.session_version THEN
        INSERT INTO cv_audit(owner,event) VALUES(NEW.id,CASE WHEN NEW.digest<>OLD.digest THEN 'Password changed and sessions revoked' ELSE 'All sessions revoked' END);
      ELSIF NEW.revision<>OLD.revision THEN
        SELECT string_agg(v.title,', ' ORDER BY v.title) INTO label FROM
          (VALUES ('1','catalog'),('2','competitors'),('3','keywords'),('4','images'),('6','tasks'),('7','reports'),('customReports','analytics'),
          ('orders','orders'),('stock','inventory'),('settlements','settlements'),('ads','advertising'),
          ('suppliers','suppliers'),('purchases','purchases'),('forecastAuto','automation')) AS v(k,title)
          WHERE OLD.workspace->v.k IS DISTINCT FROM NEW.workspace->v.k;
        INSERT INTO cv_audit(owner,event) VALUES(NEW.id,
          CASE WHEN OLD.market_feed IS NOT NULL AND NEW.market_feed IS NULL THEN 'Marketplace sync' ELSE 'Workspace saved' END
          ||coalesce(' · '||label,''));
      END IF;
      RETURN NULL;
    END;
    $audit$;
    CREATE OR REPLACE TRIGGER cv_account_activity AFTER INSERT OR UPDATE ON cv_users FOR EACH ROW EXECUTE FUNCTION cv_log_change();
    CREATE OR REPLACE TRIGGER cv_image_activity AFTER INSERT OR DELETE ON cv_images FOR EACH ROW EXECUTE FUNCTION cv_log_change();
  `)
  const audit=(owner,event)=>sql('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',owner,event)
  const trimAudit=()=>sql("DELETE FROM cv_audit WHERE occurred<now()-interval '90 days'").catch(()=>console.warn('Audit cleanup unavailable'))
  const cleanup=setInterval(trimAudit,86400000)
  cleanup.unref()
  trimAudit()
  const secretDigest=async(password,salt)=>{
    check(busy<3,429,'Try again shortly.')
    busy++
    try{return await derive(password,salt,64,{N:32768,r:8,p:3,maxmem:64*MB})}
    finally{busy--}
  }

  async function locked(owner,work){
    const client=await pool.connect()
    try{
      await client.query('BEGIN')
      const current=(await client.query('SELECT revision,workspace::text FROM cv_users WHERE id=$1 FOR UPDATE',[owner])).rows[0]
      const result=await work(current,(query,...args)=>client.query(query,args))
      await client.query('COMMIT')
      return result
    }catch(err){await client.query('ROLLBACK');throw err}
    finally{client.release()}
  }
  const markets=require('./markets.cjs')
  const env=process.env
  const account=env.MARKETPLACE_OWNER_ID
  const enabled={
    Amazon:!!(account&&env.AMAZON_CLIENT_ID&&env.AMAZON_CLIENT_SECRET&&env.AMAZON_REFRESH_TOKEN),
    Flipkart:!!(account&&env.FLIPKART_APP_ID&&env.FLIPKART_APP_SECRET),
    Meesho:!!(account&&env.MEESHO_BRIDGE_SECRET?.length>=32)
  }
  async function market(account,name){
    if(!await service(name))return false
    const custom=await vault.get(account,name)
    return custom===null?account===env.MARKETPLACE_OWNER_ID&&enabled[name]&&env:custom
  }
  function connection(account){
  const statusKey='cv:market:'+account
  const status=(name,message)=>redis.hSet(statusKey,name,message+' · '+new Date().toISOString().slice(0,16)+' UTC')
  async function stage(name,batch){
    await locked(account,async(current,query)=>{
      check(current,409,'Check workspace configuration')
      const previous=(await query('SELECT market_feed FROM cv_users WHERE id=$1',account)).rows[0].market_feed
      const feed=markets.combine(previous||{},batch)
      check(Buffer.byteLength(JSON.stringify(feed))<3900000,413,'Sync batch too large')
      const preview=markets.merge(JSON.parse(current.workspace),feed)
      check(valid(preview)&&Buffer.byteLength(JSON.stringify(preview))<3900000,409,'Check workspace capacity')
      const prior=previous?markets.merge(JSON.parse(current.workspace),previous):JSON.parse(current.workspace)
      await notifications.workspace(query,account,prior,preview)
      await query('UPDATE cv_users SET market_feed=$1 WHERE id=$2',JSON.stringify(feed),account)
    })
    await status(name,(batch.orders||[]).length+' lines · '+(batch.offers||[]).length+' offers')
  }
  async function sync(){

    const config=await administration.settings()
    if(config.maintenance||!config.polling)return
    const gates=await administration.services()
    if(!gates.Flipkart.active&&!gates.Amazon.active)return
    if(!await redis.set(statusKey+':lease','1',{NX:true,EX:840}))return
    const owner=await one("SELECT workspace FROM cv_users WHERE id=$1 AND NOT coalesce((access_policy->>'suspended')::boolean,false)",account)
    if(!owner)return
    const from=new Date(Date.now()-7*86400000).toISOString()
    async function run(name,read){
      try{await stage(name,await read())}
      catch{await status(name,'Sync failed · check credentials, data and capacity')}
    }
    const flip=await market(account,'Flipkart'),amazon=await market(account,'Amazon')
    if(flip)await run('Flipkart',()=>markets.flipOrders(flip,from))
    if(amazon){
      let headers
      await run('Amazon',async()=>{
        headers=await markets.amazonToken(amazon)
        return markets.amazonOrders(headers,from)
      })
      const skus=[...new Set((owner.workspace?.[1]||[]).filter(p=>p.Marketplace==='Amazon'&&p.SKU.trim()).map(p=>p.SKU.trim()))]
      if(headers&&skus.length){
        const start=Number(await redis.get(statusKey+':cursor'))%skus.length
        const batch=skus.slice(start).concat(skus.slice(0,start)).slice(0,15)
        let failed=0,offers=[]
        for(const sku of batch){
          if(!await market(account,'Amazon'))return
          try{offers.push(...(await markets.amazonOffers(headers,[sku])).offers)}catch{failed++}
          await new Promise(resolve=>setTimeout(resolve,1100))
        }
        await run('Amazon prices',async()=>({offers}))
        if(failed)await status('Amazon prices',offers.length+' offers · '+failed+' SKUs failed')
        await redis.set(statusKey+':cursor',String(start+batch.length))
      }
    }
  }
  return {sync,stage,statusKey}
  }
  async function sync(){
    const ids=new Set((await sql("SELECT DISTINCT owner FROM cv_seller_services WHERE enabled AND service IN ('Amazon','Flipkart')")).rows.map(r=>r.owner))
    if(account)ids.add(account)
    for(const id of ids)await connection(id).sync()
  }
  async function workspace(user){
    const account=user.id,statusKey='cv:market:'+account
    const state=await one('SELECT name,revision,workspace AS data,market_feed FROM cv_users WHERE id=$1',user.id)
    if(state.market_feed){
      await locked(account,async(current,query)=>{
        const feed=(await query('SELECT market_feed FROM cv_users WHERE id=$1',account)).rows[0].market_feed
        state.data=JSON.parse(current.workspace)
        state.revision=current.revision
        if(!feed)return
        const next=markets.merge(JSON.parse(current.workspace),feed)
        const data=JSON.stringify(next)
        if(!valid(next)||Buffer.byteLength(data)>=3900000){state.syncError='Sync paused. Check available workspace space.';return}
        if(!require('node:util').isDeepStrictEqual(next,state.data))state.revision=token()
        state.data=next
        await query('UPDATE cv_users SET workspace=$1,revision=$2,market_feed=NULL WHERE id=$3',data,state.revision,account)
      })
    }
    delete state.market_feed
    const active={}
    {
      const cfg=await administration.settings()
      for(const name of Object.keys(enabled))active[name]=!!await market(account,name)&&cfg.polling&&!cfg.maintenance
    }
    state.marketplaces={owner:user.id,enabled:active,results:await redis.hGetAll(statusKey)}
    return state
  }

  const mainSession=digest=>'cv:session:'+digest.toString('hex')

  const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8')
  const purchasesScript=read('purchases.js')
  const campaignsScript=read('campaigns.js')
  const financeScript=read('finance.js')
  const analyticsScript=read('analytics.js')
  const inventory=read('inventory.js')
  const publicAssets=new Map(Object.entries({
    'manifest.webmanifest':'application/manifest+json','sw.js':'text/javascript','app-install.js':'text/javascript',
    'offline.html':'text/html; charset=utf-8','icon-180.png':'image/png','icon-192.png':'image/png','icon-512.png':'image/png'
  }).map(([file,type])=>['GET /'+file,[fs.readFileSync(path.join(__dirname,'pwa',file)),type]]))
  const installHead='<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon-180.png"><link rel="icon" href="/icon-192.png"><meta name="theme-color" content="#6544e9"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="COMVAYU"><script defer src="/app-install.js"></script>'
  const dashboard=read('index.html').replace('</head>',installHead+'</head>').replace('<script>','<script>window.requireCloud=true</script><script src="/cloud.js"></script><script>')
  const login=read('login.html').replace('<title>',installHead+'<title>').replace('</main>','<button type="button" data-install style="color:#583acf;background:white;margin:0">Install COMVAYU</button></main>'), client=read('cloud.js')
  const activation=login.split('<button id="toggle">')[0].replace('Welcome back','Set up your account')
    .replace('Sign in to your private listing workspace.','Enter the username and one-time code you received. Choose your own password.')
    .replace('hidden id="invitation"','id="invitation"').replace('Invitation code','Setup code').replace('disabled></label>','required></label>')
    .replace('current-password','new-password').replace('>Sign in</button>','>Complete setup</button>')+
    `</main><script>
      const form=document.querySelector('form')
      form.onsubmit=async e=>{
        e.preventDefault()
        const btn=form.querySelector('button')
        btn.disabled=true
        try{
          const r=await fetch('/api/activate',{method:'POST',headers:{'Content-Type':'application/json','X-Comvayu':'1'},body:JSON.stringify(Object.fromEntries(new FormData(form)))})
          const result=await r.json()
          if(!r.ok)throw Error(result.error)
          form.reset()
          if(result.waiting){document.getElementById('error').textContent='Setup complete. Please wait for authorization before signing in.';return}
          location.replace(result.panel)
        }catch(err){document.getElementById('error').textContent=err.message;btn.disabled=false}
      }
    </script></html>`
  let busy=0
  const backupHealth={state:process.env.CV_BACKUP_BUCKET?'Checking':'Not configured',verified:null}

  const vault=await require('./seller-services.cjs')({sql,check,locked,token})
  const service=(name,q)=>administration.service(name,q)
  const notifications=await require('./notifications.cjs')({vault,service,sql,one,redis,check,body,locked})
  const billing=await require('./billing.cjs')({vault,service,notifications,sql,one,redis,locked,check,body})
  const branding=await require('./branding.cjs')({vault,service,sql,one,check,body,token,redis,hash,audit,lookup})
  const administration=await require('./admin.cjs')({vault,branding,notifications,billing,sql,one,redis,read,check,body,token,hash,secretDigest,audit,locked,backupHealth,enabled,ai,secure,folder})
  const teams=await require('./teams.cjs')({notifications,billing,sql,one,token,check,body,locked,root:administration.root})
  await branding.setup()
  const integrations=await require('./integrations.cjs')({sql,one,redis,check,body,token,hash,locked,teams,valid,notifications,administration})
  const sheets=read('sheets.gs'),apiSpec=JSON.parse(read('openapi.json'))
  const server=http.createServer(async(req,res)=>{
    if(secure)res.setHeader('Strict-Transport-Security','max-age=31536000')
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cross-Origin-Opener-Policy','same-origin')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'")
    function send(value,type='application/json'){
      res.setHeader('Content-Type',type)
      res.end(type==='application/json'?JSON.stringify(value):value)
    }
    try{
      const route=req.method+' '+req.url
      const host=(req.headers.host||'').toLowerCase().replace(/:\d+$/,'')
      const portal=route==='GET /health'?null:await branding.resolve(host)
      const session=portal?digest=>'cv:portal-session:'+portal.challenge+':'+digest.toString('hex'):mainSession
      if(portal){
        const t=portal.branding||{name:portal.name,color:'#6544e9'}
        if(route==='GET /manifest.webmanifest'){
          const manifest=JSON.parse(publicAssets.get(route)[0].toString())
          manifest.name=manifest.short_name=t.name
          manifest.description=t.tagline||t.name
          manifest.theme_color=t.color
          if(t.logo)manifest.icons=manifest.icons.slice(0,1)
          return send(JSON.stringify(manifest),'application/manifest+json')
        }
        if(/^GET \/icon-(180|192|512)\.png$/.test(route)){
          if(t.logo)return send(Buffer.from(t.logo.split(',')[1],'base64'),'image/png')
          return send(...publicAssets.get(route))
        }
        const allowed=['GET /','GET /index.html','POST /api/portal','POST /api/logout','GET /api/workspace','PUT /api/workspace','GET /api/ai','POST /api/ai','GET /api/images','POST /api/images']
        check(allowed.includes(route)||/^GET \/(analytics|finance|campaigns|inventory|purchases|cloud)\.js$/.test(route)||/^(GET|DELETE) \/api\/images\/[a-f0-9]{64}(\?business=\d+)?$/.test(route),404,'Unavailable on this domain.')
      }
      if(route==='GET /api/v1/openapi.json')return send(apiSpec)
      if(route==='GET /api/v1/sheets.gs'){
        res.setHeader('Content-Disposition','attachment; filename="COMVAYU.gs"')
        return send(sheets,'text/plain; charset=utf-8')
      }
      if(req.url.startsWith('/api/v1/'))return send(await integrations.route(req,res))
      if(publicAssets.has(route))return send(...publicAssets.get(route))
      const sid=hash(req.headers.cookie?.match(/(?:^|; *)cv_session=([a-f0-9]{64})(?:;|$)/)?.[1]||'')
      const cookie=(v,age)=>res.setHeader('Set-Cookie','cv_session='+v+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''))

      const payment=route.match(/^POST \/api\/partners\/razorpay\/([1-9]\d{0,17})$/)
      if(payment){
        const id=payment[1],config=await service('Razorpay')&&await vault.get(id,'Razorpay')
        check(config?.CUSTOMER_WEBHOOK_SECRET,404,'Unavailable')
        const raw=await body(req,250000,true),sig=req.headers['x-razorpay-signature']||''
        const {createHmac,timingSafeEqual}=require('node:crypto')
        check(/^[a-f0-9]{64}$/.test(sig)&&timingSafeEqual(Buffer.from(sig,'hex'),createHmac('sha256',config.CUSTOMER_WEBHOOK_SECRET).update(raw).digest()),403,'Invalid signature.')
        const event=JSON.parse(raw),p=event.payload?.payment?.entity
        if(['payment.captured','payment.failed'].includes(event.event)){
          check(/^pay_[A-Za-z0-9]+$/.test(p?.id)&&Number.isSafeInteger(p.amount)&&/^[A-Z]{3}$/.test(p.currency),400,'Invalid payment.')
          await notifications.add(sql,id,'Payments',event.event==='payment.captured'?'Customer payment captured':'Customer payment failed',p.id+' · '+p.currency+' '+p.amount+' minor units','customer:'+id+':'+event.event+':'+p.id)
        }
        return send({ok:true})
      }
      const bridge=route.match(/^POST \/api\/partners\/meesho(?:\/([1-9]\d{0,17}))?$/)
      if(bridge){
        const account=bridge[1]||env.MARKETPLACE_OWNER_ID
        const creds=account&&await market(account,'Meesho')
        check(creds,404,'Unavailable')
        const {stage,statusKey}=connection(account)
        const config=await administration.settings()
        check(config.polling&&!config.maintenance&&await one("SELECT id FROM cv_users WHERE id=$1 AND NOT coalesce((access_policy->>'suspended')::boolean,false)",account),503,'Imports paused')
        const sig=req.headers['x-signature']
        let batch
        const raw=await body(req,250000,true)
        try{batch=markets.partner(creds.MEESHO_BRIDGE_SECRET,req.headers['x-timestamp'],sig,raw)}
        catch{check(false,400,'Invalid signed feed')}
        check(await redis.set(statusKey+':seen:'+sig,'1',{NX:true,EX:610}),409,'Duplicate feed')
        try{await stage('Meesho',batch)}catch(e){await redis.del(statusKey+':seen:'+sig);throw e}
        return send({ok:true})
      }
      if(route==='POST /api/razorpay/webhook')return send(await billing.webhook(req))
      if(req.method!=='GET'){
        check(req.headers['x-comvayu']==='1' && (!req.headers.origin || req.headers.origin===(secure?'https://':'http://')+req.headers.host),403,'Request blocked')
      }
      if(req.url==='/admin'||req.url.startsWith('/admin/')||req.url==='/super-admin'||req.url.startsWith('/super-admin/'))return await administration.route(req,res,send)
      if(route==='GET /health'){
        await Promise.all([sql('SELECT 1'),redis.ping(),fs.promises.access(folder,fs.constants.W_OK)])
        return send({ok:true,studio:secure&&env.RAILWAY_SERVICE_ID?await redis.mGet(['cv:studio:portrait:photo','cv:studio:portrait:image','cv:studio:portrait:text']):undefined})
      }
      if(route==='POST /api/logout'){
        const ended=await redis.getDel(session(sid))
        if(ended)await audit(ended.split(':')[0],'Signed out')
        cookie('',0)
        return send({ok:true})
      }
      const config=await administration.settings()
      if(config.maintenance){
        res.setHeader('Retry-After','300')
        if(route==='GET /'||route==='GET /index.html'){
          res.statusCode=503
          return send('<title>COMVAYU maintenance</title><h1>Scheduled maintenance</h1><p>Please try again shortly.</p>','text/html; charset=utf-8')
        }
        check(false,503,'Maintenance in progress. Please try later.')
      }
      if(portal&&route==='POST /api/portal'){
        const value=await branding.redeem(portal,req,teams)
        const key=token()
        await redis.set(session(hash(key)),value,{EX:lifetime})
        cookie(key,lifetime)
        return send({ok:true})
      }
      if(route==='GET /activate')return send(activation,'text/html; charset=utf-8')
      if(route==='POST /api/activate'||route==='POST /api/signup'||route==='POST /api/login'){
        const signup=route.endsWith('signup')
        const input=await body(req,4096)
        const name=String(input?.name||'').trim().toLowerCase()
        check(/^[a-z0-9._-]{3,48}$/.test(name)&&typeof input.password==='string'&&input.password.length>=12&&input.password.length<=256,400,'Use a valid username and a password of 12–256 characters.')
        const limit=(route==='POST /api/activate'?'cv:activation:':'cv:attempts:')+name
        const [attempts]=await redis.multi().incr(limit).expire(limit,600,'NX').exec()
        check(attempts<=10 && busy<3,429,'Too many attempts. Try again later.')

        if(route==='POST /api/activate')return send(await administration.activate(input))
        if(signup)await administration.authorizeSignup(name,String(input.invite||''),invite)
        const old=await one('SELECT id,salt,digest,session_version,access_policy FROM cv_users WHERE name=$1',name)
        const salt=old?.salt||token()
        const digest=await secretDigest(input.password,salt)
        let owner=old?.id
        if(signup){
          const review=administration.root||env.COMVAYU_ADMIN_USER||env.NODE_ENV==='production'
          const result=await one('INSERT INTO cv_users(name,salt,digest,revision,access_policy) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',name,salt,digest,token(),review?JSON.stringify({suspended:true,review:'waiting',requested:new Date()}):null)
          check(result,409,'Username already registered.')
          if(review)return send({waiting:true})
          owner=result.id

        }else if(!old||!timingSafeEqual(digest,old.digest)){
          if(old)await audit(old.id,'Sign-in failed')
          check(false,401,'Incorrect username or password.')
        }else {check(!old.access_policy?.review,403,old.access_policy?.review==='waiting'?'Please wait for authorization before signing in.':'Access was not approved. Contact your administrator.');check(!old.access_policy?.suspended,403,'Account suspended. Contact your administrator.');await audit(old.id,'Signed in')}

        const key=token()
        await redis.multi().del(limit).del(session(sid)).set(session(hash(key)),owner+':'+(old?.session_version||'0'),{EX:lifetime}).exec()

        cookie(key,lifetime)
        return send({ok:true})
      }
      const [owner,version='0']=(await redis.get(session(sid))||'').split(':')
      let user=owner && await one('SELECT id,name,revision,access_policy FROM cv_users WHERE id=$1 AND session_version=$2',owner,version)
      check(!user?.access_policy?.suspended,403,'Account suspended.')
      if(portal&&user)await teams.resolve(user,portal.id)
      if(route==='GET /'||route==='GET /index.html'){
        let html=user?dashboard:login
        if(portal){
          html=user?dashboard.replace('window.requireCloud=true','window.portalId="'+portal.id+'";window.requireCloud=true'):branding.login(portal,login)
          html=html.replace('<script defer src="/app-install.js"></script>','')
        }
        return send(html,'text/html; charset=utf-8')
      }
      check(user,401,'Session expired. Sign in again.')
      if(route==='POST /api/notifications'||(req.method==='GET'&&/^\/api\/notifications(?:\/count|\?before=[1-9]\d{0,17})?$/.test(req.url)))return send(await notifications.inbox(user,req))
      if(route==='GET /api/activity'){
        const result=await sql('SELECT occurred,event FROM cv_audit WHERE owner=$1 ORDER BY id DESC LIMIT 100',user.id)
        return send({events:result.rows,backup:backupHealth})
      }
      if(route==='POST /api/security/password'||route==='POST /api/security/revoke'){
        const change=route.endsWith('/password')
        const input=await body(req,2048)
        const current=input?.current
        check(typeof current==='string'&&current.length>=12&&current.length<=256,400,'Enter your current password.')
        if(change)check(typeof input.next==='string'&&input.next.length>=12&&input.next.length<=256&&input.next!==current,400,'Use a different password of 12–256 characters.')
        const limit='cv:security:'+user.id
        const [attempts]=await redis.multi().incr(limit).expire(limit,600,'NX').exec()
        check(attempts<=5,429,'Too many attempts. Try again later.')
        const auth=await one('SELECT salt,digest FROM cv_users WHERE id=$1 AND session_version=$2',user.id,version)
        check(auth,401,'Sign in again.')
        if(!timingSafeEqual(await secretDigest(current,auth.salt),auth.digest)){
          await audit(user.id,'Account security check failed')
          check(false,403,'Incorrect current password.')
        }
        const salt=change?token():auth.salt
        const digest=change?await secretDigest(input.next,salt):auth.digest
        const updated=await sql('UPDATE cv_users SET salt=$1,digest=$2,session_version=session_version+1 WHERE id=$3 AND session_version=$4',salt,digest,user.id,version)
        check(updated.rowCount,409,'Account changed. Sign in again.')
        cookie('',0)
        await redis.del([session(sid),limit])
        return send({ok:true})
      }

      if(route==='GET /api/branding'||route==='POST /api/branding')return send(await branding.manage(user,req,teams,version))
      if(route==='GET /api/integrations'||route==='POST /api/integrations')return send(await integrations.manage(user,req))
      if(route==='GET /api/billing')return send(await billing.summary(user.id))
      if(route==='POST /api/billing')return send(await billing.manage(user.id,await body(req,2048)||{}))
      if(route==='GET /api/businesses'||route==='POST /api/businesses')return send(await teams.manage(user,req))
      const actor=user
      const image=req.url.match(/^\/api\/images\/([a-f0-9]{64})(?:\?business=([1-9]\d{0,17}))?$/)
      if(portal)check([image?.[2],req.headers['x-business']].every(x=>x===undefined||x===portal.id),403,'Business mismatch.')
      const selection=portal?.id||image?.[2]||req.headers['x-business']
      const business=selection?await teams.resolve(actor,selection,req.method!=='GET'):null
      if(business)user={id:business.owner,name:business.username,access_policy:business.access_policy,revision:business.revision}
      const extra=business&&!business.original?business.id:null
      const table=extra?'cv_businesses':'cv_users'
      const record=extra||user.id
      const write=work=>locked(user.id,async(current,q)=>{
        if(business)await teams.resolve(actor,selection,true,q)
        if(extra)current=(await q('SELECT revision,workspace::text FROM cv_businesses WHERE id=$1 FOR UPDATE',extra)).rows[0]
        return work(current,q)
      })
      const aiConfig=async(kind,policy)=>{
        if(!policy.globalAI)return vault.get(user.id,kind)
        const row=await one('SELECT enabled FROM cv_seller_services WHERE owner=$1 AND service=$2',user.id,kind)
        return row?.enabled===false?false:null
      }
      if(route==='GET /api/ai'){
        const policy=await billing.aiPolicy(user.id,user.access_policy)
        const options={...ai.capabilities(),globalAI:policy.globalAI}
        if(business?.role==='Viewer')return send({text:false,image:false})
        for(const kind of ['text','image']){
          const config=await aiConfig(kind==='text'?'AIText':'AIImage',policy)
          if(config!==null){
            options[kind]=!!config
            if(kind==='text')options.model=config?config.Provider:'Disabled'
            options[kind+'Quote']=config?{provider:config.Provider,paise:config.paise}:false
          }
        }
        options.remainingImages=Math.max(0,policy.limits.images-Number(await redis.get('cv:ai:'+user.id+':images')))
        options.analysis=policy.limits.text>0&&(options.textQuote===undefined?ai.capabilities().image:!!options.textQuote)
        if(!policy.limits.text)options.text=false
        if(!policy.limits.images)options.image=false
        return send(options)
      }
      if(route==='POST /api/ai'){
        check(req.headers['if-match']===user.revision,409,'Reload the current account before generating.')
        const payload=await body(req,1600000)
        const policy=await billing.aiPolicy(user.id,user.access_policy)
        user.access_policy=policy.limits
        const kind=payload?.task==='image'?'AIImage':'AIText'
        const config=await aiConfig(kind,policy)
        const result=await ai.assist(redis,user,payload,check,config)
        await ai.record(sql,user.id,kind,config?.Provider||((payload.photo||kind==='AIImage')?'Cloudflare':'Ollama'),config?.paise??0,result)
        await audit(user.id,'AI request completed · '+(payload.task==='image'?'image':payload.photo?'analysis':'text'))
        return send(result)
      }
      if(route==='GET /purchases.js')return send(purchasesScript,'text/javascript; charset=utf-8')
      if(route==='GET /campaigns.js')return send(campaignsScript,'text/javascript; charset=utf-8')
      if(route==='GET /finance.js')return send(financeScript,'text/javascript; charset=utf-8')
      if(route==='GET /analytics.js')return send(analyticsScript,'text/javascript; charset=utf-8')
      if(route==='GET /inventory.js')return send(inventory,'text/javascript; charset=utf-8')
      if(route==='GET /cloud.js')return send(client,'text/javascript; charset=utf-8')
      if(route==='GET /api/workspace'){
        const state=extra?await one('SELECT revision,workspace AS data FROM cv_businesses WHERE id=$1',extra):await workspace(user)
        return send({...state,...await branding.view(actor,business),name:actor.name,business:business?{id:business.id,name:business.name,role:business.role,owner:business.username}:null})
      }
      if(route==='PUT /api/workspace'){
        const payload=await body(req,4*MB)
        check(valid(payload?.data),400,'Invalid workspace or missing product reference.')
        const previous=await one("SELECT workspace->'stock' AS stock,workspace->'purchases' AS purchases FROM "+table+" WHERE id=$1 AND revision=$2",record,String(payload.revision))
        if(previous)check(purchasing.preserved(previous,payload.data),409,'Purchase order history changed. Reload this workspace.')
        if(previous?.stock?.length){
          const next=payload.data.stock
          check(next&&next.length>=previous.stock.length&&require('node:util').isDeepStrictEqual(previous.stock,next.slice(0,previous.stock.length)),409,'Stock history changed. Reload and record a new movement.')
        }
        const revision=token()
        const result=await write(async(current,q)=>{
          const updated=await q('UPDATE '+table+' SET workspace=$1,revision=$2 WHERE id=$3 AND revision=$4',JSON.stringify(payload.data),revision,record,String(payload.revision))
          if(updated.rowCount)await notifications.workspace(q,user.id,JSON.parse(current.workspace),payload.data,business?.name)
          if(updated.rowCount&&business)await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',user.id,'Workspace saved · '+business.name+' · '+actor.name)
          return updated
        })
        check(result.rowCount,409,'Workspace changed in another tab. Download your changes before reloading.')
        return send({revision})
      }

      if(route==='GET /api/images'){
        return send((await sql('SELECT id,bytes FROM cv_images WHERE owner=$1 AND business IS NOT DISTINCT FROM $2 ORDER BY created_at DESC',user.id,extra)).rows)
      }
      if(route==='POST /api/images'){
        const bytes=await body(req,5*MB,true)
        const mime=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':bytes.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null
        check(mime,415,'Choose a PNG, JPEG or WebP image.')
        check(req.headers['if-match']===user.revision,409,'Reload this workspace before uploading.')
        const id=token()
        await write(async(current,query)=>{
          check(current.revision===user.revision,409,'Reload before uploading.')
          const usage=await query('SELECT COALESCE(sum(bytes),0) AS used FROM cv_images WHERE owner=$1',user.id)
          const cap=await billing.limits(user.id,query)
          check(Number(usage.rows[0].used)+bytes.length<=cap.storage*MB,413,'Image quota reached ('+cap.storage+' MB).')
          await query('INSERT INTO cv_images(id,owner,mime,bytes,business) VALUES($1,$2,$3,$4,$5)',id,user.id,mime,bytes.length,extra)
          await fs.promises.writeFile(path.join(folder,id),bytes,{flag:'wx',mode:0o600})
        })

        return send({url:'/api/images/'+id})
      }


      if(image && req.method==='DELETE'){
        await write(async(current,query)=>{
          check(req.headers['if-match']===current.revision,409,'Reload your workspace first.')
          check(!current.workspace?.includes(image[1]),409,'This image is still linked to a record.')
          check((await query('DELETE FROM cv_images WHERE id=$1 AND owner=$2 AND business IS NOT DISTINCT FROM $3',image[1],user.id,extra)).rowCount,404,'Image unavailable')
        })
        await fs.promises.unlink(path.join(folder,image[1]))

        return send({ok:true})
      }
      if(image && req.method==='GET'){
        const row=await one('SELECT mime FROM cv_images WHERE id=$1 AND owner=$2 AND business IS NOT DISTINCT FROM $3',image[1],user.id,extra)
        check(row,404,'Image unavailable')
        res.setHeader('Cross-Origin-Resource-Policy','same-origin')
        return send(await fs.promises.readFile(path.join(folder,image[1])),row.mime)
      }
      check(false,404,'Not found')
    }catch(e){
      res.statusCode=e.status||500
      if(!e.status)console.error(e.code||'Request error')
      send({error:e.status?e.message:'Unable to complete request.'})
    }
  })
  if(enabled.Amazon||enabled.Flipkart||env.COMVAYU_SELLER_KEY){
    const poll=()=>sync().catch(()=>console.warn('Marketplace poll interrupted'))
    const timer=setInterval(poll,900000)
    server.once('listening',poll)
    server.once('close',()=>clearInterval(timer))
  }
  const jobs=[]
  function schedule(fn,interval){
    let busy=false
    const run=async()=>{
      if(busy)return
      busy=true
      try{await fn()}catch{console.warn('Notification job interrupted',fn.name)}finally{busy=false}
    }
    jobs.push(setInterval(run,interval))
    server.once('listening',run)
  }
  schedule(branding.refresh,3600000)
  schedule(notifications.remind,3600000)
  schedule(notifications.deliver,30000)
  server.once('close',()=>jobs.forEach(clearInterval))
  server.headersTimeout=15000
  server.requestTimeout=60000
  server.keepAliveTimeout=5000
  let backupJob,backupTimer
  if(process.env.CV_BACKUP_BUCKET&&require.main===module){
    const backup=require('./backup.cjs')
    const run=()=>{
      if(backupJob)return
      backupJob=Promise.resolve().then(()=>backup.daily(pool,folder,backup.bucket())).then(key=>{
        backupHealth.state='Verified'
        backupHealth.verified=new Date(Number(key.split('/')[2].slice(0,13))).toISOString()
      }).catch(e=>{
        backupHealth.state='Backup check failed'
        console.error('Daily backup failed',e.name,e.$metadata?.httpStatusCode||'')
      }).finally(()=>{backupJob=null})
    }
    server.once('listening',run)
    backupTimer=setInterval(run,3600000)
  }
  server.on('close',()=>{clearInterval(cleanup);clearInterval(backupTimer);redis.destroy();pool.end()})
  // Temporary synthetic check
  if(require.main===module&&env.RAILWAY_SERVICE_ID==='16daf4ef-61b4-4299-8ed3-84dcb0f67812'&&env.RAILWAY_ENVIRONMENT_ID==='09bce1f0-244d-4ca6-a0a0-0a44339d2d59'){
    server.once('listening',async()=>{
      if(!await redis.set('cv:studio:probe2','1',{NX:true}))return
      const photo='/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAHwAW8DASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKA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/wDxVH9s0Oz/AA/zD6pPujxCivb/APhAPDH/AEDP/I8v/wAVR/wgHhj/AKBn/keX/wCKo/tmh2f4f5h9Un3R4hXS+AP+R307/tp/6LavSv8AhAPDH/QM/wDI8v8A8VVnT/CGhaXfR3tlY+VcR52P5ztjIIPBYjoTWdbNqNSlKCT1TXT/ADKhhZxkm2jcooor547wooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/9k='
      for(const task of ['photo','image','text']){
        let code='starting'
        const request=async(url,opts)=>{
          const r=await fetch(url,opts)
          const data=await r.clone().json().catch(()=>null)
          const item=(data?.result||data)?.choices?.[0]
          const error=data?.errors?.[0]||data?.error
          const msg=String(error?.message||'')
          code=[r.status,Number(error?.code)||0,msg.match(/prompt|width|height|resolution|dimension|size|tokens|invalid|moderation|credit|limit|large|image|format|model|maximum|length|[0-9]{2,5}/gi)?.slice(0,12).join('_')].join('-')
          return r
        }
        try{
          const prompt='Create a clean commercial studio photograph of a royal blue bottle with a black cap and gold circle. '+('Use natural lighting and a light background, with the bottle in sharp focus. '.repeat(12))+'\nFront view. Preserve the exact product, colors and markings.'
          if(task==='text')await ai.generate('image',prompt,request)
          else await ai.withPhoto(task,task==='photo'?'Analyze the visible product. Write 6 distinct photo prompts of at most 40 words each. Separate prompts with || and no numbering.':prompt,photo,request)
          code='ok'
        }catch(e){code+='-'+(['Invalid JPEG','Invalid image','Empty response'].includes(e.message)?e.message:e.name)}
        await redis.set('cv:studio:portrait:'+task,code,{EX:1200})
      }
    })
  }
  return server
}
module.exports={createApp}
if(require.main===module){
  const prod=process.env.NODE_ENV==='production'
  if(prod && !fs.readFileSync('/proc/self/mountinfo','utf8').includes(' /data '))throw Error('Persistent /data mount required')
  createApp(prod?'/data/images':'./local-images',process.env.COMVAYU_INVITE,prod)
    .then(server=>{
      const stop=()=>{server.close();setTimeout(()=>process.exit(1),25000).unref()}
      process.once('SIGTERM',stop)
      process.once('SIGINT',stop)
      server.listen(Number(process.env.PORT||8080),prod?'0.0.0.0':'127.0.0.1',()=>console.log('COMVAYU ready with PostgreSQL and Redis'))
    })
    .catch(e=>{console.error('Startup failed',e.code||e.name);process.exit(1)})
}
