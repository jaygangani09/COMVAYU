'use strict'
const {resolveTxt}=require('node:dns').promises
const {isIP}=require('node:net')
const canonical='comvayu-production.up.railway.app'
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
module.exports=async function branding({billing,vault,service,sql,one,check,body,token,redis,hash,audit,lookup=resolveTxt}){
  const setup=()=>sql(`ALTER TABLE cv_businesses ADD COLUMN IF NOT EXISTS branding jsonb;
    ALTER TABLE cv_businesses ADD COLUMN IF NOT EXISTS hostname text;
    ALTER TABLE cv_businesses ADD COLUMN IF NOT EXISTS challenge text;
    ALTER TABLE cv_businesses ADD COLUMN IF NOT EXISTS verified timestamptz;
    ALTER TABLE cv_businesses ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX IF NOT EXISTS cv_verified_host ON cv_businesses(hostname) WHERE verified IS NOT NULL`)
  const mainHost=host=>host===canonical||host==='localhost'||host==='127.0.0.1'||(host===process.env.RAILWAY_PUBLIC_DOMAIN&&host.endsWith('.up.railway.app'))
  const active="approved AND verified > now()-interval '48 hours'"
  const eligible=`NOT coalesce((u.access_policy->>'suspended')::boolean,false)
      AND NOT coalesce((u.access_policy->>'archived')::boolean,false)
      AND NOT coalesce((u.access_policy->>'staff')::boolean,false)
      AND NOT coalesce((u.access_policy->>'auditor')::boolean,false)`
  const allowed=async owner=>await billing.allowed(owner,'Domains')&&await service('Domains')&&(await vault.get(owner,'Domains'))!==false
  async function resolve(host){
    if(mainHost(host))return null
    check(await service('Domains'),404,'Domain unavailable.')
    const b=await one(`SELECT b.owner,b.id,b.name,b.branding,b.hostname,b.challenge FROM cv_businesses b JOIN cv_users u ON u.id=b.owner
      WHERE b.hostname=$1 AND ${active} AND ${eligible}`,host)
    check(b&&await allowed(b.owner),404,'Domain unavailable.')
    return b
  }
  const validHost=h=>typeof h==='string'&&h.length<=240&&h.includes('.')&&!mainHost(h)&&!isIP(h)&&
    !/(^|\.)(railway\.app|railway\.internal|localhost|local|internal|railway\.com)$/.test(h)&&
    /^[a-z]{2,63}$/.test(h.split('.').pop())&&h.split('.').every(s=>/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
  async function verify(b){
    let records=[]
    try{records=await lookup('_comvayu.'+b.hostname)}catch{}
    check(records.some(v=>v.join('')==='comvayu-verification='+b.challenge),409,'TXT record not found. Check the value and allow time for DNS propagation.')
    try{
      const result=await sql('UPDATE cv_businesses SET verified=now() WHERE id=$1 AND challenge=$2',b.id,b.challenge)
      check(result.rowCount,409,'Domain changed. Refresh the page.')
    }catch(e){if(e.code==='23505')check(false,409,'This domain is already verified for another business.');throw e}
  }
  async function refresh(){
    if(!await service('Domains'))return
    const rows=await sql("SELECT id,hostname,challenge FROM cv_businesses WHERE approved AND verified<now()-interval '12 hours'")
    for(const b of rows.rows)try{await verify(b)}catch{}
  }
  const list=async()=> (await sql(`SELECT b.id,b.name,u.name AS owner,hostname,verified,approved,(${active}) AS active
    FROM cv_businesses b JOIN cv_users u ON u.id=b.owner WHERE hostname IS NOT NULL ORDER BY verified DESC NULLS LAST`)).rows
  async function review(actor,data){
    check(typeof data.id==='string'&&/^[1-9]\d{0,17}$/.test(data.id)&&typeof data.approve==='boolean',400,'Invalid domain decision.')
    const b=await one('SELECT owner,id,hostname,challenge,verified FROM cv_businesses WHERE id=$1',data.id)
    check(b?.hostname&&b.hostname===data.hostname,409,'Domain changed. Refresh settings.')
    if(data.approve){
      check(await allowed(b.owner),409,'Custom domains are disabled.')
      check(b.verified,409,'Owner verification is required.')
      await verify(b)
    }
    const updated=await sql('UPDATE cv_businesses SET approved=$1,challenge=CASE WHEN $1 THEN challenge ELSE $4 END,verified=CASE WHEN $1 THEN verified ELSE NULL END WHERE id=$2 AND challenge=$3',data.approve,b.id,b.challenge,token())
    check(updated.rowCount,409,'Domain changed. Refresh settings.')
    await audit(actor,(data.approve?'Approved':'Disabled')+' domain · '+b.hostname)
    return {ok:true}
  }
  async function view(actor,business){
    const b=business?await one('SELECT owner,branding,hostname,('+active+') AS active FROM cv_businesses WHERE id=$1',business.id):
      await one('SELECT owner,branding,hostname,('+active+') AS active FROM cv_businesses WHERE owner=$1 AND original',actor.id)
    return {theme:b?.branding||null,domain:b?.active&&await allowed(b.owner)?b.hostname:null}
  }
  function validateTheme(t){
    check(typeof t?.name==='string'&&t.name.trim()&&t.name.length<=36&&typeof t.tagline==='string'&&t.tagline.length<=120&&!/[\x00-\x1f<>]/.test(t.name+t.tagline),400,'Enter a display name and plain text tagline.')
    check(typeof t.color==='string'&&/^#[0-9a-f]{6}$/i.test(t.color),400,'Invalid brand color.')
    const [r,g,b]=t.color.slice(1).match(/../g).map(x=>parseInt(x,16)/255).map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4)
    check(.2126*r+.7152*g+.0722*b<=.1833,400,'Choose a darker color for readable white text.')
    if(t.logo){
      check(typeof t.logo==='string'&&t.logo.length<220000&&/^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(t.logo),400,'Choose a PNG or JPEG logo.')
      const bytes=Buffer.from(t.logo.split(',')[1],'base64')
      check(bytes.length>32&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.readUInt32BE(16)===192&&bytes.readUInt32BE(20)===192,400,'Use a 192 px logo.')
    }
    return {name:t.name.trim(),tagline:t.tagline.trim(),color:t.color,logo:t.logo||''}
  }
  const ticket=(b,code)=>'cv:portal:'+hash(b.challenge+':'+code).toString('hex')
  async function manage(actor,req,teams,version){
    const id=req.headers['x-business']||(await teams.list(actor)).businesses.find(b=>b.home)?.id
    const role=(await teams.resolve(actor,id)).role
    const read=()=>one('SELECT id,hostname,challenge,branding,verified,approved,('+active+') AS active FROM cv_businesses WHERE id=$1',id)
    const data=req.method==='POST'?await body(req,240000):null
    const domainsEnabled=await allowed((await one('SELECT owner FROM cv_businesses WHERE id=$1',id)).owner)
    if(['code','domain','verify'].includes(data?.action))check(domainsEnabled,403,'Custom domains are disabled.')
    if(data?.action==='code'){
      const b=await read()
      check(b.active,403,'Domain inactive.')
      const code=token().slice(0,24)
      await redis.set(ticket(b,code),actor.id+':'+version,{EX:120})
      return {code,hostname:b.hostname}
    }
    check(role==='Owner',403,'Only the owner can change branding.')
    const result=async()=>{const row=await read();return {...row,domainsEnabled,active:domainsEnabled&&row.active}}
    if(!data)return result()
    if(data.action==='save'||data.action==='reset'){
      const theme=data.action==='reset'?null:JSON.stringify(validateTheme(data.theme))
      await sql('UPDATE cv_businesses SET branding=$1 WHERE id=$2',theme,id)
    }else if(data.action==='domain'||data.action==='remove'){
      const h=data.action==='remove'?null:String(data.hostname||'').trim().toLowerCase()
      check(h===null||validHost(h),400,'Use a public hostname only, such as shop.example.com.')
      await sql('UPDATE cv_businesses SET hostname=$1,challenge=$2,verified=NULL,approved=false WHERE id=$3',h,h?token():null,id)
    }else if(data.action==='verify'){
      const b=await read()
      check(b.hostname,400,'Set a hostname first.')
      check(await redis.set('cv:dns-check:'+id,'1',{NX:true,EX:15}),429,'Wait 15 seconds before checking DNS again.')
      await verify(b)
    }else check(false,400,'Unknown branding action.')
    await audit(actor.id,'Business branding · '+data.action+' · #'+id)
    return result()
  }
  async function redeem(portal,req,teams){
    const {code}=await body(req,512)||{}
    check(typeof code==='string'&&/^[a-f0-9]{24}$/.test(code),403,'Invalid access code.')
    const value=await redis.getDel(ticket(portal,code))
    check(value,403,'Code expired or already used.')
    const [id,version]=value.split(':')
    const actor=await one('SELECT id,access_policy FROM cv_users WHERE id=$1 AND session_version=$2',id,version)
    check(actor,403,'Access denied.')
    await teams.resolve(actor,portal.id)
    await audit(id,'Business portal sign-in · '+portal.hostname)
    return value
  }
  function login(b,template){
    const t=b.branding||{name:b.name,color:'#6544e9',tagline:''}
    const mark=t.logo?'<img width="40" height="40" alt="" src="'+t.logo+'">':''
    return template.split('<main>')[0].replace('Sign in · COMVAYU','Sign in · '+escape(t.name)).replaceAll('#6544e9',t.color)+
      '<main><strong>'+mark+escape(t.name)+'</strong><p>'+escape(t.tagline)+'</p><h1>Workspace sign-in</h1>'+
      '<p>Open <a target="_blank" rel="noopener" href="https://'+canonical+'/#business-'+b.id+'">your account</a> and select Get portal code in account settings. Paste it here within two minutes.</p>'+
      '<form><label>Access code<input name="code" autocomplete="one-time-code" required maxlength="24"></label><button>Open workspace</button><p role="alert"></p></form></main>'+
      `<script>document.querySelector('form').onsubmit=async e=>{
        e.preventDefault()
        try{
          const r=await fetch('/api/portal',{method:'POST',headers:{'X-Comvayu':'1','Content-Type':'application/json'},body:JSON.stringify({code:e.target.elements.code.value.trim()})})
          if(!r.ok)throw Error((await r.json()).error)
          location.replace('/')
        }catch(err){document.querySelector('[role=alert]').textContent=err.message}
      }</script></html>`
  }
  return {validHost,setup,resolve,review,list,view,manage,redeem,login,refresh}
}
