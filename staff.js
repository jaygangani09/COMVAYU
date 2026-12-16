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
  get('rows').innerHTML=matches.map(a=>'<tr><td><b>'+escapeText(a.name)+'</b></td><td><span class="tag '+(a.suspended?'warn':'')+'">'+(a.suspended?'Suspended':'Enabled')+'</span></td><td>'+(a.lastLogin?new Date(a.lastLogin).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}):'—')+'</td><td>'+a.requests+'</td><td>'+(writable&&(!a.suspended||a.reversible)?'<button data-id="'+a.id+'">'+(a.suspended?'Reactivate':'Suspend')+'</button>':'—')+'</td></tr>').join('')||
    '<tr><td colspan="5">'+(accounts.length?'No matching sellers.':'No sellers assigned yet.')+'</td></tr>'
}
async function refresh(){
  get('message').textContent=''
  try{
    const data=await request('api/overview')
    accounts=data.users;writable=data.writable
    get('identity').textContent=data.name
    const suspended=accounts.filter(a=>a.suspended).length
    const metrics=[['Assigned sellers',accounts.length],['Enabled',accounts.length-suspended],['Suspended',suspended],['AI completions · 30 days',accounts.reduce((sum,x)=>sum+x.requests,0)]]
    get('cards').innerHTML=metrics.map(([title,n])=>'<article>'+title+'<b>'+n+'</b></article>').join('')
    render()
  }catch(e){showError(e)}
}
get('search').oninput=render
get('status').onchange=render
get('refresh').onclick=refresh
get('rows').onclick=async e=>{
  const a=accounts.find(x=>x.id===e.target.dataset.id)
  if(!a||!confirm((a.suspended?'Reactivate ':'Suspend ')+a.name+'? Existing sessions will end.'))return
  e.target.disabled=true
  try{await request('api/status',{target:a.id,suspended:!a.suspended});await refresh()}
  catch(err){showError(err);e.target.disabled=false}
}
get('exit').onclick=async()=>{try{await request('logout',{});location.replace(base)}catch(e){showError(e)}}
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
setTimeout(()=>location.replace(base),1800000)
refresh()
