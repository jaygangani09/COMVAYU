'use strict'
const {randomBytes,createHmac,timingSafeEqual}=require('node:crypto')
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function base32(bytes){
  const bits=[...bytes].map(n=>n.toString(2).padStart(8,'0')).join('')
  return bits.match(/.{5}/g).map(b=>alphabet[parseInt(b,2)]).join('')
}
function verify(secret,code,last){
  if(!/^\d{6}$/.test(code))return
  const now=Math.floor(Date.now()/30000)
  for(const step of [now,now-1,now+1]){
    if(step<=last)continue
    const b=Buffer.alloc(8)
    b.writeBigUInt64BE(BigInt(step))
    const d=createHmac('sha1',Buffer.from(secret,'hex')).update(b).digest()
    const expected=String((d.readUInt32BE(d[19]&15)&0x7fffffff)%1000000).padStart(6,'0')
    if(timingSafeEqual(Buffer.from(expected),Buffer.from(code)))return step
  }
}
module.exports=async({sql,redis,vault,token,hash,check,locked})=>{
  await sql('ALTER TABLE cv_users ADD COLUMN IF NOT EXISTS admin_factor text')
  const prefix='cv:admin-mfa:'
  async function begin(row,name,scope){
    const challenge=token()
    const pending={id:row.id,version:String(row.session_version),scope}
    const response={challenge}
    if(!row.admin_factor){
      const secret=randomBytes(20)
      response.setup=base32(secret)
      const label=scope==='cv_master'?'Super Admin':'Admin'
      const uri='otpauth://totp/COMVAYU:'+encodeURIComponent(name+' ('+label+')')+'?secret='+response.setup+'&issuer=COMVAYU&algorithm=SHA1&digits=6&period=30'
      response.qr=await require('qrcode').toDataURL(uri,{width:260,margin:4})
      pending.setup=vault.seal(row.id,'setup:'+challenge,{secret:secret.toString('hex')})
    }
    await redis.set(prefix+challenge,JSON.stringify(pending),{EX:300})
    return response
  }
  async function finish(input,scope,allowed){
    const challenge=input?.challenge
    check(typeof challenge==='string'&&/^[a-f0-9]{64}$/.test(challenge),403,'Sign in again.')
    const key=prefix+challenge,p=JSON.parse(await redis.get(key)||'null')
    check(p&&p.scope===scope,403,'Verification expired. Start again.')
    const rate=prefix+'attempts:'+p.id
    const [count]=await redis.multi().incr(rate).expire(rate,300,'NX').exec()
    check(count<=6,429,'Too many codes. Wait five minutes and sign in again.')
    const code=String(input.code||'').trim().replace(/[ -]/g,'').toLowerCase()
    return locked(p.id,async(_,q)=>{
      const row=(await q('SELECT id,name,session_version,admin_factor,access_policy FROM cv_users WHERE id=$1',p.id)).rows[0]
      check(row&&String(row.session_version)===p.version&&allowed(row)&&!!row.admin_factor!==!!p.setup,403,'Account changed. Sign in again.')
      const factor=p.setup?vault.open(p.id,'setup:'+challenge,p.setup):vault.open(p.id,'admin-totp',row.admin_factor)
      const step=verify(factor.secret,code,factor.last??-1)
      const recovery=step===undefined&&factor.codes?.indexOf(hash(code).toString('hex'))
      check(step!==undefined||Number.isInteger(recovery)&&recovery>=0,403,'Invalid or used code. Try the next code.')
      check(await redis.getDel(key),403,'Verification expired. Start again.')
      let codes
      if(p.setup){
        codes=Array.from({length:8},()=>randomBytes(8).toString('hex'))
        factor.codes=codes.map(c=>hash(c).toString('hex'))
      }
      if(step!==undefined)factor.last=step
      else factor.codes.splice(recovery,1)
      await q('UPDATE cv_users SET admin_factor=$1 WHERE id=$2',vault.seal(p.id,'admin-totp',factor),p.id)
      await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',p.id,p.setup?'Authenticator enrolled':step!==undefined?'Authenticator verified':'Recovery code used')
      await redis.del(rate)
      return {row,codes}
    })
  }
  return {begin,finish}
}
module.exports.client=function(base){
  const form=document.querySelector('form'),intro=document.getElementById('intro'),title=document.querySelector('h1')
  let challenge=''
  form.onsubmit=async e=>{
    e.preventDefault()
    const btn=form.querySelector('button')
    btn.disabled=true
    try{
      const res=await fetch(base+(challenge?'/verify':'/login'),{method:'POST',headers:{'X-Comvayu':'1','Content-Type':'application/json'},body:JSON.stringify({...Object.fromEntries(new FormData(form)),challenge})})
      const data=await res.json()
      if(!res.ok)throw Error(data.error)
      if(data.challenge){
        challenge=data.challenge
        title.textContent=data.setup?'Set up Google Authenticator':'Two-step verification'
        intro.textContent=data.setup?'Scan this QR code in Google Authenticator. On this phone, tap + in the app, choose Enter a setup key and select Time based.':'Enter a fresh six-digit code from Google Authenticator or a one-time recovery code.'
        form.innerHTML=(data.setup?'<img alt="Authenticator QR code" style="width:100%;max-width:240px;display:block;margin:auto"><label>Setup key<input readonly id="seed" style="font:14px monospace;padding:6px"></label>':'')+'<label>Verification code<input name="code" required maxlength="24" autocomplete="one-time-code"></label><div id="error" role="alert"></div><button>Verify</button><a href="'+base+'">Start again</a>'
        if(data.setup){
          form.querySelector('img').src=data.qr
          document.getElementById('seed').value=data.setup
          document.getElementById('seed').onclick=function(){this.select()}
        }
        form.elements.code.focus()
      }else if(data.codes){
        title.textContent='Save your recovery codes'
        intro.textContent='Store these privately away from your phone. Each replaces one authenticator code and is shown only once.'
        form.innerHTML='<pre style="font-size:16px;user-select:all"></pre><a href="'+base+'">Continue to dashboard</a>'
        form.querySelector('pre').textContent=data.codes.join(String.fromCharCode(10))
        form.onsubmit=e=>e.preventDefault()
      }else location.replace(base)
    }catch(err){document.getElementById('error').textContent=err.message;btn.disabled=false}
  }
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
}
