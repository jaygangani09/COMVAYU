const el=id=>document.getElementById(id)
const escapeText=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const when=v=>v?new Date(v).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}):'—'
const mb=n=>(Number(n)/1048576).toFixed(2)+' MB'
const badge=(label,ok=true)=>'<span class="tag '+(ok?'':'warn')+'">'+escapeText(label)+'</span>'
const line=(k,v)=>'<div class="row line"><span>'+escapeText(k)+'</span><b>'+v+'</b></div>'
const tabs=['Overview','Users','Activity','System','Settings']
let page=0,state,admin,search='',roleFilter=''
async function api(url,body){
  const res=await fetch('/super-admin/'+url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Comvayu':'1'},body:body?JSON.stringify(body):undefined})
  if(res.status===401){location.replace('/super-admin');throw Error('Session expired')}
  const result=await res.json()
  if(!res.ok)throw Error(result.error)
  return result
}
function table(head,body){
  return '<div class="scroll"><table><thead><tr>'+head.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>'
}
function activity(limit){
  return '<article><h2>Recent activity</h2>'+table(['Account','Event','Time · IST'],state.events.slice(0,limit).map(e=>'<tr><td>'+escapeText(e.name)+'</td><td>'+escapeText(e.event)+'</td><td>'+when(e.occurred)+'</td></tr>').join(''))+'</article>'
}
function usersImageCount(){return state.users.reduce((n,u)=>n+u.generatedImages,0)}
function system(){
  return '<div class="pair"><article><h2>Infrastructure</h2>'+line('PostgreSQL',mb(state.database))+line('Redis',badge(state.redis?'Connected':'Unavailable',state.redis))+line('Image storage',badge(state.writable?'Writable':'Unavailable',state.writable))+line('Images generated · 30 days',usersImageCount())+line('Private images',mb(state.users.reduce((s,u)=>s+u.bytes,0)))+line('Application backup',badge(state.backup.state,state.backup.state==='Verified'))+line('Last verified · IST',when(state.backup.verified))+'</article><article><h2>Service configuration</h2>'+
    Object.entries({Ollama:state.ai.text,Cloudflare:state.ai.image,...state.enabled}).map(([k,v])=>line(k,badge(v?'Configured':'Not configured',v))).join('')+line('Marketplace imports',state.settings.polling?'Enabled':'Paused')+'<p>Configuration shows credential availability. Live provider requests are not issued here.</p></article></div>'
}
function listing(){
  const managers=new Map(state.users.filter(u=>['Admin','Auditor'].includes(u.role)).map(u=>[u.id,u.name]))
  const users=state.users.filter(u=>(!roleFilter||u.role===roleFilter)&&u.name.includes(search.toLowerCase().trim()))
  if(!users.length)return '<p>No matching users.</p>'
  return table(['Account','Access','Assigned to','Status','Last login · IST','AI · 30 days','Image generations','Image storage','Text / h · Images / day',''],users.map(u=>'<tr><td><b>'+escapeText(u.name)+'</b><small>#'+u.id+' · '+escapeText(u.plan)+'</small></td><td>'+u.role+'</td><td>'+(u.role==='Seller'?escapeText(managers.get(u.manager)||'Unassigned'):'—')+'</td><td>'+badge(u.suspended?'Suspended':'Enabled',!u.suspended)+'</td><td>'+when(u.lastLogin)+'</td><td>'+u.generations+'</td><td>'+u.generatedImages+'</td><td>'+mb(u.bytes)+'</td><td>'+u.text+' · '+u.images+'</td><td>'+(admin&&u.role!=='Super Admin'?'<button data-edit="'+u.id+'">Manage</button>':'')+'</td></tr>').join(''))
}
function render(){
  el('nav').innerHTML=tabs.slice(0,admin?5:4).map((s,i)=>'<button data-tab="'+i+'" class="'+(i===page?'on':'')+'">'+s+'</button>').join('')
  el('title').textContent=page?tabs[page]:'Platform overview'
  const users=state.users,suspended=users.filter(x=>x.suspended).length
  if(!page){
    const metrics=[['Registered users',users.length],['Enabled accounts',users.length-suspended],['Suspended',suspended],['AI completions · 30 days',users.reduce((s,u)=>s+u.generations,0)]]
    el('content').innerHTML='<div class="cards">'+metrics.map(([k,v])=>'<article>'+k+'<b>'+v+'</b></article>').join('')+'</div>'+system()+activity(6)
  }else if(page===1){
    el('content').innerHTML='<article><div class="row"><h2>Account directory</h2><select id="roleFilter" aria-label="Filter by role"><option value="">All roles</option><option>Admin</option><option>Seller</option><option>Auditor</option></select><input id="search" aria-label="Search users" placeholder="Search usernames"></div><div id="directory">'+listing()+'</div></article>'
    el('roleFilter').value=roleFilter
    el('roleFilter').onchange=e=>{roleFilter=e.target.value;el('directory').innerHTML=listing()}
    el('search').value=search
    el('search').oninput=e=>{search=e.target.value;el('directory').innerHTML=listing()}
  }else if(page===2)el('content').innerHTML=activity(100)
  else if(page===3)el('content').innerHTML=system()
  else if(admin){
    const s=state.settings
    el('content').innerHTML='<article><h2>Platform controls</h2><form id="prefs"><label>Administration brand<input name="brand" maxlength="50" required value="'+escapeText(s.brand)+'"></label>'+
      [['registration','Allow registration with invitations'],['polling','Allow marketplace imports'],['maintenance','Maintenance mode · pause seller access and imports']].map(([k,v])=>'<label><input type="checkbox" name="'+k+'" '+(s[k]?'checked':'')+'> '+v+'</label>').join('')+
      '<p>Maintenance keeps admin sign-in and health checks available. Tell users to save their changes before enabling it.</p><button class="primary">Save settings</button></form></article>'
    el('prefs').onsubmit=async e=>{
      e.preventDefault()
      const f=new FormData(e.target)
      if(!confirm('Apply these platform settings to all accounts?'))return
      try{await api('api/settings',{brand:f.get('brand'),registration:f.has('registration'),polling:f.has('polling'),maintenance:f.has('maintenance')});await loadState();el('message').textContent='Settings saved.'}catch(e){error(e)}
    }
  }
}
function error(e){el('message').textContent=e.message}
async function loadState(){
  el('message').textContent=''
  try{
    state=await api('api/overview')
    admin=state.me.role==='Super Admin'
    el('identity').textContent=state.me.name+' · '+state.me.role
    el('brand').textContent=state.settings.brand
    el('invite').hidden=!admin||!state.settings.registration
    el('refreshTime').textContent='Updated '+when(Date.now())+' IST'
    render()
  }catch(e){error(e)}
}
function dialog(title,fields,label,submit){
  const pop=el('popup')
  pop.innerHTML='<h2>'+escapeText(title)+'</h2><form>'+fields+'<p role="alert"></p><div class="row"><button type="button" id="cancel">Cancel</button><button class="primary">'+label+'</button></div></form>'
  pop.showModal()
  el('cancel').onclick=()=>pop.close()
  pop.querySelector('form').onsubmit=async e=>{
    e.preventDefault()
    const f=new FormData(e.target)
    e.submitter.disabled=true
    try{await submit(f,pop);await loadState()}catch(err){pop.querySelector('[role=alert]').textContent=err.message;e.submitter.disabled=false}
  }
}
el('invite').onclick=()=>dialog('Invite user','<label>New username<input name="name" minlength="3" maxlength="48" required></label><p>Creates a single-use code for this username, valid for 24 hours. Share it privately.</p>','Create invitation',async(f,pop)=>{
  const data=await api('api/invite',{name:f.get('name')})
  pop.innerHTML='<h2>Invitation ready</h2><p>Use this code at the seller sign-up page with username <b>'+escapeText(f.get('name'))+'</b>.</p><label>Invitation code<input readonly value="'+escapeText(data.code)+'"></label><button id="done">Done</button>'
  el('done').onclick=()=>pop.close()
})
el('popup').onclose=()=>el('popup').replaceChildren()
el('content').onclick=e=>{
  const u=state.users.find(x=>x.id===e.target.dataset.edit)
  if(!u||!admin)return
  const options=(list,value)=>list.map(v=>'<option '+(v===value?'selected':'')+'>'+v+'</option>').join('')
  dialog('Manage '+u.name,'<label>Role<select name="role">'+options(['Seller','Admin','Auditor'],u.role)+'</select></label><p>Admins can manage assigned sellers. Auditors can only view assigned sellers.</p><label id="assignment">Assigned to<select name="manager"><option value="">Unassigned</option>'+state.users.filter(x=>x.id!==u.id&&['Admin','Auditor'].includes(x.role)&&!x.suspended).map(x=>'<option value="'+x.id+'" '+(u.manager===x.id?'selected':'')+'>'+escapeText(x.name)+' · '+x.role+'</option>').join('')+'</select></label><label>Plan label<select name="plan">'+options(['Standard','Trial','Custom'],u.plan)+'</select></label><p>Labels do not start billing. Set a limit to zero to disable that AI feature.</p><label>Text and analysis requests per hour<input name="text" type="number" min="0" max="300" required value="'+u.text+'"></label><label>Image requests per day<input name="images" type="number" min="0" max="50" required value="'+u.images+'"></label><label><input type="checkbox" name="suspended" '+(u.suspended?'checked':'')+'> Suspend account</label><p>Saving signs this user out on every device.</p>','Save access',async(f,pop)=>{
    await api('api/account',{target:u.id,role:f.get('role'),manager:f.get('role')==='Seller'?f.get('manager'):'',plan:f.get('plan'),text:Number(f.get('text')),images:Number(f.get('images')),suspended:f.has('suspended')})
    pop.close()
  })
  const role=el('popup').querySelector('[name=role]')
  role.onchange=()=>{el('assignment').hidden=role.value!=='Seller'}
  role.onchange()
}
el('nav').onclick=e=>{if(e.target.dataset.tab!==undefined){page=Number(e.target.dataset.tab);render()}}
el('refresh').onclick=loadState
el('exit').onclick=async()=>{try{await api('logout',{});location.replace('/super-admin')}catch(e){error(e)}}
setTimeout(()=>location.replace('/super-admin'),1800000)
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
loadState()
