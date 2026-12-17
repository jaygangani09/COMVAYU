'use strict'
const get=id=>document.getElementById(id)
const base=location.pathname.replace(/\/$/,'')
const escapeText=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
let accounts=[],writable=false
async function request(path,data){
  const r=await fetch(base+'/'+path,{method:data?'POST':'GET',headers:{'X-Comvayu':'1','Content-Type':'application/json'},body:data?JSON.stringify(data):undefined})
  if(r.status===401){location.replace(base);throw Error('Session expired')}
  const result=await r.json()
  if(!r.ok)throw Error(result.error)
  return result
}
get('assistant').onclick=()=>get('adminAI').showModal()
get('closeAI').onclick=()=>get('adminAI').close()
get('askAI').onsubmit=async e=>{
  e.preventDefault()
  const btn=e.submitter,out=get('aiAnswer')
  btn.disabled=true
  out.textContent='Thinking…'
  try{out.textContent=(await request('api/assistant',{input:e.target.querySelector('textarea').value})).answer}
  catch(err){out.textContent=err.message}
  finally{btn.disabled=false}
}
function showError(error){get('message').textContent=error.message}
function render(){
  const search=get('search').value.trim().toLowerCase()
  const matches=accounts.filter(a=>a.name.includes(search)&&(!get('status').value||get('status').value===(a.review==='waiting'?'Awaiting authorization':a.review?'Access unavailable':a.suspended?'Suspended':'Enabled')))
  get('rows').innerHTML=matches.map(a=>'<tr><td><b>'+escapeText(a.name)+'</b><small>'+(a.own?'Created by you':'Assigned to you')+'</small></td><td><span class="tag '+(a.suspended?'warn':'')+'">'+(a.review==='waiting'?'Awaiting authorization':a.review?'Access unavailable':a.suspended?'Suspended':'Enabled')+'</span></td><td>'+(a.lastLogin?new Date(a.lastLogin).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}):'—')+'</td><td>'+a.requests+'</td><td>'+(writable&&(!a.suspended||a.reversible)?'<button data-id="'+a.id+'">'+(a.suspended?'Activate':'Deactivate')+'</button>':'—')+'</td><td>'+(writable?'<button data-history="'+a.id+'">View activity</button>':'—')+'</td></tr>').join('')||
    '<tr><td colspan="6">'+(accounts.length?'No matching sellers.':'No sellers to display.')+'</td></tr>'
}
let recentVersion=0
async function recentActivity(){
  const version=++recentVersion
  const panel=get('recent'),rows=get('recentRows')
  panel.hidden=!writable||!get('directory').hidden
  if(panel.hidden||document.hidden)return
  try{
    const {events}=await request('api/recent-sellers')
    if(version!==recentVersion)return
    const creator=escapeText(get('identity').textContent)
    rows.innerHTML=events.map(e=>{
      const time=new Date(e.occurred).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'})
      return '<tr><td>'+escapeText(e.name)+'</td><td>'+creator+'</td><td>'+escapeText(e.event)+'</td><td>'+time+'</td></tr>'
    }).join('')||'<tr><td colspan="4">No seller activity yet.</td></tr>'
  }catch{
    if(version===recentVersion)rows.innerHTML='<tr><td colspan="4">Unable to load activity. Retrying…</td></tr>'
  }
}
setInterval(recentActivity,10000)
document.addEventListener('visibilitychange',recentActivity)
function selectSection(section){
  for(const key of ['overview','users']){
    const current=section===key
    get(key).classList.toggle('on',current)
    if(current)get(key).setAttribute('aria-current','page')
    else get(key).removeAttribute('aria-current')
  }
  get('cards').style.display=section==='overview'?'grid':'none'
  get('directory').hidden=section!=='users'
  recentActivity()
}
get('overview').onclick=()=>selectSection('overview')
get('users').onclick=()=>selectSection('users')
async function refresh(){
  get('notice').textContent=''
  get('message').textContent=''
  try{
    const data=await request('api/overview')
    get('addSeller').hidden=!data.canCreate
    accounts=data.users;writable=data.writable
    get('assistant').hidden=get('announce').hidden=!writable
    get('identity').textContent=data.name
    const suspended=accounts.filter(a=>a.suspended&&!a.review).length
    const metrics=[[writable?'Sellers you created':'Assigned sellers',accounts.length],['Enabled',accounts.filter(a=>!a.suspended).length],['Suspended',suspended],['AI completions · 30 days',accounts.reduce((sum,x)=>sum+x.requests,0)]]
    get('cards').innerHTML=metrics.map(([title,n])=>'<article>'+title+'<b>'+n+'</b></article>').join('')
    render()
    recentActivity()
  }catch(e){showError(e)}
}
const popup=get('createSeller'),form=get('sellerForm')
get('addSeller').onclick=()=>{
  form.reset()
  get('createError').textContent=''
  popup.showModal()
}
get('cancel').onclick=()=>popup.close()
popup.onclose=()=>form.reset()
form.onsubmit=async e=>{
  e.preventDefault()
  const data=new FormData(form)
  const password=data.get('password')
  if(password!==data.get('repeat')){
    get('createError').textContent='Passwords do not match.'
    return
  }
  get('saveSeller').disabled=true
  get('createError').textContent=''
  try{
    const result=await request('api/sellers',{name:data.get('name'),password})
    popup.close()
    selectSection('users')
    get('search').value=''
    get('status').value=''
    await refresh()
    get('notice').textContent='Seller '+result.name+' submitted. Please wait for authorization before sign-in.'
  }catch(err){get('createError').textContent=err.message}
  finally{get('saveSeller').disabled=false}
}

get('search').oninput=render
get('status').onchange=render
get('refresh').onclick=refresh
const historyDialog=get('history')
get('closeHistory').onclick=()=>historyDialog.close()
let historySeller
historyDialog.onclose=()=>{historySeller=null;get('entries').replaceChildren()}
async function updateHistory(){
  const seller=historySeller
  if(!seller||document.hidden)return
  try{
    const {events}=await request('api/seller-history',{target:seller.id})
    if(historySeller!==seller)return
    get('entries').innerHTML=events.map(e=>'<div class="line">'+escapeText(e.event)+'<small>'+new Date(e.occurred).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+'</small></div>').join('')||'No recorded activity.'
  }catch(err){if(historySeller===seller)get('entries').textContent=err.message}
}
setInterval(updateHistory,10000)
get('rows').onclick=async e=>{
  if(e.target.dataset.history){
    historySeller=accounts.find(x=>x.id===e.target.dataset.history)
    if(!historySeller)return
    get('historyTitle').textContent=historySeller.name+' · Seller activity'
    get('entries').textContent='Loading…'
    historyDialog.showModal()
    return updateHistory()
  }
  const a=accounts.find(x=>x.id===e.target.dataset.id)
  if(!a||!confirm((a.suspended?'Activate ':'Deactivate ')+a.name+'? Existing sessions will end.'))return
  e.target.disabled=true
  try{await request('api/status',{target:a.id,suspended:!a.suspended});await refresh()}
  catch(err){showError(err);e.target.disabled=false}
}
get('announce').onclick=()=>{
  get('announcementForm').reset()
  get('announcementForm').querySelector('[role=alert]').textContent=''
  get('announcement').showModal()
}
get('dismiss').onclick=()=>get('announcement').close()
get('announcementForm').onsubmit=async e=>{
  e.preventDefault()
  e.submitter.disabled=true
  try{
    const result=await request('api/announce',Object.fromEntries(new FormData(e.target)))
    get('announcement').close()
    get('notice').textContent='Announcement sent to '+result.count+' sellers.'
  }catch(err){e.target.querySelector('[role=alert]').textContent=err.message}
  finally{e.submitter.disabled=false}
}
get('exit').onclick=async()=>{try{await request('logout',{});location.replace(base)}catch(e){showError(e)}}
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
setTimeout(()=>location.replace(base),1800000)
refresh()
