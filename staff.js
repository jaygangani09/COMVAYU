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
function showError(error){get('message').textContent=error.message}
function render(){
  const search=get('search').value.trim().toLowerCase()
  const matches=accounts.filter(a=>a.name.includes(search)&&(!get('status').value||get('status').value===(a.suspended?'Suspended':'Enabled')))
  get('rows').innerHTML=matches.map(a=>'<tr><td><b>'+escapeText(a.name)+'</b><small>'+(a.own?'Created by you':'Assigned to you')+'</small></td><td><span class="tag '+(a.suspended?'warn':'')+'">'+(a.suspended?'Suspended':'Enabled')+'</span></td><td>'+(a.lastLogin?new Date(a.lastLogin).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}):'—')+'</td><td>'+a.requests+'</td><td>'+(writable&&(!a.suspended||a.reversible)?'<button data-id="'+a.id+'">'+(a.suspended?'Activate':'Deactivate')+'</button>':'—')+'</td></tr>').join('')||
    '<tr><td colspan="5">'+(accounts.length?'No matching sellers.':'No sellers to display.')+'</td></tr>'
}
function selectSection(section){
  for(const key of ['overview','users']){
    const current=section===key
    get(key).classList.toggle('on',current)
    if(current)get(key).setAttribute('aria-current','page')
    else get(key).removeAttribute('aria-current')
  }
  get('cards').style.display=section==='overview'?'grid':'none'
  get('directory').hidden=section!=='users'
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
    get('identity').textContent=data.name
    const suspended=accounts.filter(a=>a.suspended).length
    const metrics=[[writable?'Sellers you created':'Assigned sellers',accounts.length],['Enabled',accounts.length-suspended],['Suspended',suspended],['AI completions · 30 days',accounts.reduce((sum,x)=>sum+x.requests,0)]]
    get('cards').innerHTML=metrics.map(([title,n])=>'<article>'+title+'<b>'+n+'</b></article>').join('')
    render()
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
    get('notice').textContent='Seller '+result.name+' created and assigned to you. Sign-in is enabled.'
  }catch(err){get('createError').textContent=err.message}
  finally{get('saveSeller').disabled=false}
}

get('search').oninput=render
get('status').onchange=render
get('refresh').onclick=refresh
get('rows').onclick=async e=>{
  const a=accounts.find(x=>x.id===e.target.dataset.id)
  if(!a||!confirm((a.suspended?'Activate ':'Deactivate ')+a.name+'? Existing sessions will end.'))return
  e.target.disabled=true
  try{await request('api/status',{target:a.id,suspended:!a.suspended});await refresh()}
  catch(err){showError(err);e.target.disabled=false}
}
get('exit').onclick=async()=>{try{await request('logout',{});location.replace(base)}catch(e){showError(e)}}
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
setTimeout(()=>location.replace(base),1800000)
refresh()
