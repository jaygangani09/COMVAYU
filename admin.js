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
function activity(limit,events=state.events){
  return '<article id="recentEvents"><h2>Recent activity</h2>'+table(['Account','Created by','Event','Time · IST'],events.slice(0,limit).map(e=>'<tr><td>'+escapeText(e.name)+'</td><td>'+escapeText(e.creator||'—')+'</td><td>'+escapeText(e.event)+'</td><td>'+when(e.occurred)+'</td></tr>').join(''))+'</article>'
}
function usersImageCount(){return state.users.reduce((n,u)=>n+u.generatedImages,0)}
function system(){
  return '<div class="pair"><article><h2>Infrastructure</h2>'+line('PostgreSQL',mb(state.database))+line('Redis',badge(state.redis?'Connected':'Unavailable',state.redis))+line('Image storage',badge(state.writable?'Writable':'Unavailable',state.writable))+line('Images generated · 30 days',usersImageCount())+line('Private images',mb(state.users.reduce((s,u)=>s+u.bytes,0)))+line('Application backup',badge(state.backup.state,state.backup.state==='Verified'))+line('Last verified · IST',when(state.backup.verified))+'</article><article><h2>Service configuration</h2>'+
    Object.entries({Ollama:state.ai.text,Cloudflare:state.ai.image,...state.enabled}).map(([k,v])=>line(k,badge(v?'Configured':'Not configured',v))).join('')+line('Marketplace imports',state.settings.polling?'Enabled':'Paused')+'<p>Configuration shows credential availability. Live provider requests are not issued here.</p></article></div>'
}
let statusFilter=''
const statusOf=u=>u.review==='waiting'?'Awaiting approval':u.review?'Rejected':u.archived?'Removed':u.pending?'Pending':u.suspended?'Suspended':'Enabled'
const visibleUsers=()=>state.users.filter(u=>(!roleFilter||u.role===roleFilter)&&
  (statusFilter?statusOf(u)===statusFilter:!u.archived)&&u.name.includes(search.toLowerCase().trim()))
function listing(){
  const creators=new Map(state.users.map(x=>[x.id,x.name]))
  const managers=new Map(state.users.filter(u=>['Admin','Auditor'].includes(u.role)).map(u=>[u.id,u.name]))
  const users=visibleUsers()
  if(!users.length)return '<p>No matching users.</p>'
  return table(['Account','Role','Status','Actions','Assigned to','Created by','Last login · IST','AI · 30 days','Storage'],users.map(u=>{
    const action=(key,label)=>'<button data-user="'+u.id+'" data-action="'+key+'">'+label+'</button>'
    const buttons=u.review?action('monitor','Monitor'):u.role==='Super Admin'?'Protected':action('monitor','Monitor')+(u.role==='Seller'&&!u.archived&&!u.pending?action('billing','Billing')+action('services','Services'):'')+(u.archived?action('restore','Restore'):
      (u.pending?(u.role==='Admin'?action('setPassword','Set password'):'')+action('reissue','New code'):'<button data-edit="'+u.id+'">Manage</button>'+action(u.suspended?'activate':'deactivate',u.suspended?'Activate':'Deactivate'))+action('remove','Remove'))
    return '<tr><td><b>'+escapeText(u.name)+'</b><small>#'+u.id+' · '+escapeText(u.plan)+'</small></td><td>'+u.role+'</td><td>'+badge(statusOf(u),!u.suspended)+'</td><td class="actions">'+buttons+'</td><td>'+(u.role==='Seller'?escapeText(managers.get(u.manager)||'Unassigned'):'—')+'</td><td>'+escapeText(creators.get(u.createdBy)||'—')+'</td><td>'+when(u.lastLogin)+'</td><td>'+u.generations+'</td><td>'+mb(u.bytes)+'</td></tr>'
  }).join(''))
}
function setupDetails(result,pop){
  pop.innerHTML='<h2>Account ready for setup</h2><p>Send these details privately. The code works once and expires in 24 hours. After setup, approve access in Requests.</p><label>Setup page<input readonly value="'+escapeText(location.origin+'/activate')+'"></label><label>Username<input readonly value="'+escapeText(result.name)+'"></label><label>Setup code<input readonly value="'+escapeText(result.code)+'"></label><button id="done">Done</button>'
  el('done').onclick=()=>pop.close()
}
function passwordFields(){
  return '<div id="passwordFields"><label>Password<input name="password" type="password" autocomplete="new-password" required minlength="12" maxlength="256"></label><label>Confirm password<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="12" maxlength="256"></label><p>Use 12–256 characters. Approve the account in Requests before sign-in at /admin.</p></div>'
}
function checkedPassword(f){
  const value=f.get('password')
  if(!value?.trim())throw Error('Enter a password.')
  if(value!==f.get('confirmPassword'))throw Error('Passwords do not match.')
  return value
}
function passwordSuccess(result,pop){
  pop.innerHTML='<h2>Awaiting approval</h2><p><b>'+escapeText(result.name)+'</b> needs approval in Requests before signing in at /admin.</p><button id="done">Done</button>'
  el('done').onclick=()=>pop.close()
}
function addAccount(role){
  const setup=role==='Admin'?'<label><input type="checkbox" name="useCode"> Use a one-time setup code instead</label>'+passwordFields():'<p>The seller chooses a password using a private setup code.</p>'
  dialog('Add '+role,'<label>Username<input name="name" required minlength="3" maxlength="48" autocomplete="off"></label>'+setup,'Create account',async(f,pop)=>{
    const direct=role==='Admin'&&!f.has('useCode')
    const result=await api('api/manage',{action:'create',name:f.get('name'),role,password:direct?checkedPassword(f):undefined})
    page=1
    search=result.name
    statusFilter=roleFilter=''
    if(direct)passwordSuccess(result,pop)
    else setupDetails(result,pop)
  })
  if(role==='Admin')el('popup').querySelector('[name=useCode]').onchange=e=>{
    const box=el('passwordFields')
    box.hidden=e.target.checked
    for(const field of box.querySelectorAll('input')){
      field.disabled=box.hidden
      if(box.hidden)field.value=''
    }
  }
}
async function accountAction(u,action){
  if(!u||!admin)return
  const pop=el('popup')
  if(action==='setPassword'){
    return dialog('Set password for '+u.name,passwordFields()+'<p>Saving invalidates the previous setup code.</p>','Set password and submit',async(f,pop)=>{
      const result=await api('api/manage',{action,target:u.id,password:checkedPassword(f)})
      passwordSuccess(result,pop)
    })
  }
  if(action==='monitor'){
    const result=await api('api/manage',{action,target:u.id})
    const assigned=state.users.filter(x=>x.manager===u.id).map(x=>x.name)
    pop.innerHTML='<div class="row"><h2>'+escapeText(u.name)+'</h2><button id="done">Close</button></div>'+
      line(u.role,badge(statusOf(u),!u.suspended))+line('Created by',escapeText(state.users.find(x=>x.id===u.createdBy)?.name||'—'))+line('Last login · IST',when(u.lastLogin))+line('Last activity · IST',when(u.lastActivity))+
      (u.pending?line('Setup expires · IST',when(u.expires)):'')+
      line('AI completions · 30 days',u.generations)+line('Images generated · 30 days',u.generatedImages)+line('Image storage',mb(u.bytes))+
      line('Text per hour / images per day',u.text+' / '+u.images)+
      (u.role==='Seller'?line('Assigned to',escapeText(state.users.find(x=>x.id===u.manager)?.name||'Unassigned')):'<p>Assigned sellers · '+escapeText(assigned.join(', ')||'None')+'</p>')+
      (!u.archived&&!u.pending?'<button id="revoke">Sign out all sessions</button>':'')+
      '<h3>Latest 100 events</h3>'+result.events.map(e=>'<div class="line"><span>'+escapeText(e.event)+'</span><small>'+when(e.occurred)+' IST</small></div>').join('')
    el('done').onclick=()=>pop.close()
    if(el('revoke'))el('revoke').onclick=()=>accountAction(u,'revoke').catch(error)
    pop.showModal()
    return
  }
  const note={
    activate:'Enable sign-in for this account?',
    deactivate:'Block sign-in and end all current sessions?',
    revoke:'Sign out this account on every device?',
    reissue:'Replace the previous setup code with a new one?',
    remove:'Remove from the active directory, end sessions and clear assignments? Data will be retained. Use the Removed filter to restore.',
    restore:'Restore to the directory? Access stays disabled until you activate the account or issue a new setup code.'
  }
  if(!note[action]||!confirm(u.name+' · '+note[action]))return
  const result=await api('api/manage',{target:u.id,action})
  if(result.code){setupDetails(result,pop);pop.showModal()}
  else if(pop.open)pop.close()
  await loadState()
  el('message').textContent='Updated '+u.name+' · '+action
}
function exportDirectory(){
  const rows=visibleUsers().map(u=>[u.id,u.name,u.role,statusOf(u),u.manager,u.lastLogin,u.lastActivity,u.generations,u.generatedImages,u.bytes])
  const data=[['ID','Username','Role','Status','Manager ID','Last login UTC','Last activity UTC','AI completions 30 days','Images 30 days','Image bytes'],...rows]
  const csv=data.map(row=>row.map(v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}))
  link.download='COMVAYU-accounts.csv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}

const serviceInfo={
  AIText:['AI text & photo analysis'],AIImage:['AI image generation'],
  Razorpay:['Razorpay','Controls new checkout. Existing renewals, issued links, invoices and cancellations remain with Razorpay.','Set the key ID, API secret, webhook secret, mode and at least one paid plan ID.'],
  Resend:['Resend','Controls verification and email delivery. Deactivation drops queued emails. In-app alerts continue.','Set RESEND_API_KEY and COMVAYU_EMAIL_FROM.'],
  Amazon:['Amazon','Controls order and competitor price polling.','Set MARKETPLACE_OWNER_ID, AMAZON_CLIENT_ID, AMAZON_CLIENT_SECRET and AMAZON_REFRESH_TOKEN.'],
  Flipkart:['Flipkart','Controls scheduled order imports.','Set MARKETPLACE_OWNER_ID, FLIPKART_APP_ID and FLIPKART_APP_SECRET.'],
  Meesho:['Meesho','Controls incoming signed order imports.','Set MARKETPLACE_OWNER_ID and MEESHO_BRIDGE_SECRET (32+ characters).'],
  Domains:['Custom domains','Controls all custom portals and new domain requests. Pausing preserves approvals. Each hostname still needs verification and approval.','']
}
async function sellerServices(u,change={action:'summary'}){
  const data=await api('api/seller-services',{target:u.id,...change})
  const bill=await api('api/billing',{target:u.id,action:'summary'})
  const pop=el('popup')
  const title=name=>serviceInfo[name][0]
  pop.innerHTML='<h2>'+escapeText(u.name)+' · Services</h2><p>'+bill.plan+' · '+bill.limits.text+' text/hour · '+bill.limits.images+' images/day</p>'+(bill.plan==='Free'?'<p>Free uses global AI. Active custom keys and rates apply only on paid plans. Inactive services stay blocked.</p>':'')+'<p>Saving replaces this seller’s settings and pauses the service. Unconfigured services follow platform defaults.</p>'+
    (!data.ready?'<p>Set COMVAYU_SELLER_KEY in Railway to enable configuration.</p>':'')+
    data.items.map(({name,saved,active,master,info})=>'<div class="row line"><div style="flex:1"><b>'+title(name)+'</b><br><small>'+
      (info?escapeText(info)+' · ':'')+(!saved?(name.startsWith('AI')?'Global default':'Use default'):active?'Active':'Inactive')+(master?'':' · Master off')+'</small></div>'+
      (saved&&name.startsWith('AI')?'<button data-global="'+name+'">Use global default</button>':'')+
      '<button data-edit="'+name+'" '+(!data.ready?'disabled':'')+'>⚙ Configure</button>'+
      '<button data-toggle="'+name+'" '+(!saved||!active&&(!master||!data.ready)?'disabled':'')+'>'+(active?'Deactivate':'Activate')+'</button></div>').join('')+
    '<p>Enable master switches under Settings → External services.</p><p role="alert"></p><button id="done">Close</button>'
  el('done').onclick=()=>pop.close()
  if(!pop.open)pop.showModal()
  for(const item of data.items){
    const {name,fields,active}=item
    const reset=pop.querySelector('[data-global="'+name+'"]')
    if(reset)reset.onclick=async()=>{
      if(!confirm('Remove this seller’s saved '+title(name)+' key and rate and switch to the global default?'))return
      reset.disabled=true
      try{await sellerServices(u,{name,action:'global'})}
      catch(err){pop.querySelector('[role=alert]').textContent=err.message;reset.disabled=false}
    }
    pop.querySelector('[data-toggle="'+name+'"]').onclick=async e=>{
      e.target.disabled=true
      try{await sellerServices(u,{name,action:active?'deactivate':'activate'})}
      catch(err){pop.querySelector('[role=alert]').textContent=err.message;e.target.disabled=false}
    }
    pop.querySelector('[data-edit="'+name+'"]').onclick=()=>{
      if(name==='AIText'||name==='AIImage'){
        dialog(u.name+' · '+title(name),'<p>Saving pauses this feature until activated. The rate applies to every successful request within plan limits. Usage is recorded for manual billing.</p><label>Provider<select name="Provider"><option>Cloudflare</option><option>OpenAI</option></select></label><label id="cfId">Cloudflare account ID<input name="Account" autocomplete="off"></label><label>API key or Workers AI token<input type="password" required name="Key" autocomplete="new-password"></label><label>INR per result (0 for included)<input name="Rate" type="number" required min="0" max="99999.99" step="0.01" value="0"></label>','Save inactive',f=>sellerServices(u,{name,action:'save',values:Object.fromEntries(f)}))
        pop.querySelector('select').onchange=e=>el('cfId').hidden=e.target.value==='OpenAI'
        return
      }
      const hint={Domains:'Primary business only. Verify DNS in Branding, connect the hostname in Railway and approve in Settings.',
        Razorpay:'Complete either section or both. Saving replaces both sections. Send payment.captured and payment.failed to the customer URL below. Send subscription events to /api/razorpay/webhook.',
        Meesho:'Use a unique signing secret of at least 32 characters for this seller’s bridge.'}
      const url=['Razorpay','Meesho'].includes(name)?'<p style="overflow-wrap:anywhere">'+location.origin+'/api/partners/'+name.toLowerCase()+'/'+u.id+'</p>':''
      dialog(u.name+' · '+title(name),'<p>'+ (hint[name]||'Enter all values. Saved credentials cannot be displayed.')+'</p>'+url+
        fields.map(k=>(k==='CUSTOMER_KEY_ID'?'<h3>Customer payments · seller account</h3>':k==='RAZORPAY_KEY_ID'?'<h3>Subscriptions · COMVAYU account only</h3><p>Use at least one platform plan ID.</p>':'')+'<label>'+k+'<input '+(name==='Razorpay'?'':'required')+' maxlength="4096" autocomplete="new-password" type="'+(/hostname|EMAIL_FROM|_ID$/.test(k)?'text':'password')+'" name="'+k+'"></label>').join(''),
        'Save inactive',f=>sellerServices(u,{name,action:'save',values:Object.fromEntries(f)}))
    }
  }
}
function externalServices(){
  return '<article id="serviceControls"><h2>External services</h2><p>Master switches apply to every seller. Configure individual accounts under Users → Services. Setup checks configuration only. Changes take effect without a redeploy.</p>'+
    Object.entries(state.services).map(([key,s])=>{
      const [label,description,setup]=serviceInfo[key]
      const paused=['Amazon','Flipkart','Meesho'].includes(key)&&(!state.settings.polling||state.settings.maintenance)
      const status=!s.ready?'Setup required':!s.active?'Inactive':paused?'Paused by platform':'Active'
      const action=s.active?'Deactivate':'Activate'
      const extra=key==='Domains'?' · '+state.domains.filter(b=>b.active&&s.active).length+' live':key==='Razorpay'&&state.paymentMode?' · '+escapeText(state.paymentMode)+' mode':''
      return '<div class="row line"><div style="flex:1 1 260px;overflow-wrap:anywhere"><b>'+label+'</b> '+badge(status,s.active&&!paused)+extra+
        '<p>'+description+'</p>'+(!s.ready?'<small>'+setup+'</small>':'')+'</div><button data-service="'+key+'" aria-label="'+action+' '+label+'" '+(!s.ready?'disabled':s.active?'':'class="primary"')+'>'+action+'</button></div>'
    }).join('')+'</article>'
}
async function tokenizer(){
  const host=el('content')
  host.innerHTML='<article>Loading AI usage…</article>'
  const {items}=await api('api/tokenizer')
  if(page!==6)return
  host.innerHTML='<div id="tokenCards" class="cards"></div><article><h2>AI usage · current month (IST)</h2><p>Token counts come from provider responses. Missing counts include older requests and images without token data. Seller usage includes team activity. Live request counters reset hourly for text and daily for images.</p><div class="row"><input id="tokenSearch" placeholder="Search account or creator"><select id="tokenRole"><option value="">All accounts</option><option>Seller</option><option>Admin</option></select><select id="tokenPlan"><option value="">All plans</option><option>Free</option><option>Basic</option><option>Pro</option><option>Enterprise</option></select><label><input type="checkbox" id="tokenHigh"> Near limit only</label></div><p>At 80% usage, review the next plan or check the administrator’s limits. Suggestions never change billing.</p><div id="tokenRows"></div></article><article><h2>Seller usage by creator</h2><p>Excludes admins’ own requests. Filters apply to both tables.</p><div id="tokenGroups"></div></article>'
  const fmt=n=>Number(n).toLocaleString('en-IN')
  const sum=(rows,k)=>rows.reduce((s,r)=>s+Number(r[k]),0)
  const count=(r,k)=>r[k]==null&&Number(r.calls)?'—':fmt(r[k])
  function draw(){
    const role=el('tokenRole').value,plan=el('tokenPlan').value,q=el('tokenSearch').value.trim().toLowerCase()
    const rows=items.filter(r=>(!role||r.role===role)&&(!plan||r.plan===plan)&&(!el('tokenHigh').checked||r.advice)&&(r.name+' '+r.manager).toLowerCase().includes(q))
    el('tokenCards').innerHTML=[['Reported tokens',sum(rows,'tokens')],['AI results',sum(rows,'calls')],['Missing token counts',sum(rows,'missing')],['Near limit',rows.filter(r=>r.advice).length]].map(([k,n])=>'<article>'+k+'<b>'+fmt(n)+'</b></article>').join('')
    el('tokenRows').innerHTML=rows.length?table(['Account','Plan','Created by','Input','Output','Total tokens','Missing','Text / hour','Images / day','Monthly results','Fees','Recommendation'],rows.map(r=>'<tr><td><b>'+escapeText(r.name)+'</b><small>'+r.role+(r.current?'':' · past role')+'</small></td><td>'+r.plan+'</td><td>'+escapeText(r.manager)+'</td><td>'+count(r,'inputs')+'</td><td>'+count(r,'outputs')+'</td><td>'+count(r,'tokens')+'</td><td>'+fmt(r.missing)+'</td><td>'+(r.current?r.text+' / '+r.limits.text:'—')+'</td><td>'+(r.current?r.images+' / '+r.limits.images:'—')+'</td><td>'+fmt(r.calls)+' ('+fmt(r.generated)+' images)</td><td>₹'+(r.fees/100).toFixed(2)+'</td><td>'+(r.advice?badge(r.advice,false):'—')+(r.current&&r.role==='Seller'?'<button data-action="billing" data-user="'+r.id+'">Billing</button>':'')+'</td></tr>').join('')):'<p>No matching accounts.</p>'
    const groups=new Map()
    for(const r of rows)if(r.role==='Seller'){
      if(!groups.has(r.manager))groups.set(r.manager,[])
      groups.get(r.manager).push(r)
    }
    el('tokenGroups').innerHTML=table(['Creator','Sellers','Results','Reported tokens','Missing counts'],[...groups].map(([name,list])=>'<tr><td>'+escapeText(name)+'</td><td>'+list.length+'</td><td>'+fmt(sum(list,'calls'))+'</td><td>'+fmt(sum(list,'tokens'))+'</td><td>'+fmt(sum(list,'missing'))+'</td></tr>').join(''))
  }
  for(const id of ['tokenSearch','tokenRole','tokenPlan','tokenHigh'])el(id).oninput=draw
  draw()
}
function render(){
  const queue=state.users.filter(u=>u.review==='waiting')
  tabs[6]='Tokenizer'
  tabs[7]='Plans & pricing'
  tabs[5]='Requests ('+queue.length+')'
  el('nav').innerHTML=tabs.slice(0,admin?8:4).map((s,i)=>'<button data-tab="'+i+'" class="'+(i===page?'on':'')+'">'+s+'</button>').join('')
  el('title').textContent=page?tabs[page]:'Platform overview'
  if(page===7&&admin)return pricingPage().catch(error)
  if(page===6&&admin)return tokenizer().catch(error)
  if(page===5&&admin){
    el('content').innerHTML='<article><h2>Access requests</h2><p>Only approved accounts can sign in. Rejection blocks this username permanently.</p>'+
      (queue.length?queue.map(u=>'<div class="row line"><div><b>'+escapeText(u.name)+'</b> · '+u.role+'<p>'+escapeText(state.users.find(a=>a.id===u.createdBy)?.name||'Direct registration')+' · '+when(u.requested)+' IST</p></div><button class="primary" data-review="approve" data-id="'+u.id+'">Approve</button><button data-review="reject" data-id="'+u.id+'">Reject</button></div>').join(''):'<p>No requests waiting.</p>')+'</article>'
    return
  }
  const users=state.users.filter(u=>!u.archived),suspended=users.filter(x=>x.suspended&&!x.pending).length
  if(!page){
    const metrics=[['Registered users',users.length],['Enabled accounts',users.filter(u=>!u.suspended).length],['Suspended',suspended],['AI completions · 30 days',users.reduce((s,u)=>s+u.generations,0)]]
    el('content').innerHTML='<div class="cards">'+metrics.map(([k,v])=>'<article>'+k+'<b>'+v+'</b></article>').join('')+'</div>'+system()+activity(6)
  }else if(page===1){
    el('content').innerHTML='<article><div class="row"><h2>Account directory</h2><select aria-label="Account status" id="statusFilter"><option value="">Current accounts</option><option>Enabled</option><option>Pending</option><option>Suspended</option><option>Removed</option></select><select id="roleFilter" aria-label="Filter by role"><option value="">All roles</option><option>Admin</option><option>Seller</option><option>Auditor</option></select><input id="search" aria-label="Search users" placeholder="Search usernames"><button id="exportUsers">Export CSV</button></div><div id="directory">'+listing()+'</div></article>'
    el('statusFilter').value=statusFilter
    el('statusFilter').onchange=e=>{statusFilter=e.target.value;el('directory').innerHTML=listing()}
    el('exportUsers').onclick=exportDirectory
    el('roleFilter').value=roleFilter
    el('roleFilter').onchange=e=>{roleFilter=e.target.value;el('directory').innerHTML=listing()}
    el('search').value=search
    el('search').oninput=e=>{search=e.target.value;el('directory').innerHTML=listing()}
  }else if(page===2){
    el('content').innerHTML='<label>Activity by admin<select id="eventAdmin"><option value="">All accounts</option>'+state.users.filter(u=>u.role==='Admin').map(u=>'<option value="'+u.id+'">'+escapeText(u.name)+' and their sellers</option>').join('')+'</select></label>'+activity(100)
    el('eventAdmin').onchange=()=>updateEvents(true)
  }
  else if(page===3)el('content').innerHTML=system()
  else if(admin){
    const s=state.settings
    el('content').innerHTML='<article><h2>Platform controls</h2><form id="prefs"><label>Administration brand<input name="brand" maxlength="50" required value="'+escapeText(s.brand)+'"></label>'+
      [['registration','Allow registration with invitations'],['polling','Allow marketplace imports'],['maintenance','Maintenance mode · pause seller access and imports']].map(([k,v])=>'<label><input type="checkbox" name="'+k+'" '+(s[k]?'checked':'')+'> '+v+'</label>').join('')+
      '<p>Maintenance keeps admin sign-in and health checks available. Tell users to save their changes before enabling it.</p><button class="primary">Save settings</button></form></article>'
    el('content').insertAdjacentHTML('afterbegin',externalServices())
    el('content').insertAdjacentHTML('beforeend','<article><h2>Business domains</h2><p>Check the owner, DNS and Railway HTTPS configuration before approval. Disabling a domain invalidates its portal sessions.</p>'+
      (state.domains.length?table(['Hostname','Business','Owner','Status','Decision'],state.domains.map((b,i)=>'<tr><td>'+escapeText(b.hostname)+'</td><td>'+escapeText(b.name)+'</td><td>'+escapeText(b.owner)+'</td><td>'+(!state.services.Domains.active?'Paused':b.active?'Active':b.approved?'DNS check overdue':b.verified?'Verified':'Waiting for TXT')+'</td><td>'+((b.approved||state.services.Domains.active)&&b.verified?'<button data-domain="'+i+'">'+(b.approved?'Disable':'Approve')+'</button>':'—')+'</td></tr>').join('')):'<p>No custom domains requested.</p>')+'</article>')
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
    el('newAdmin').hidden=el('newSeller').hidden=!admin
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
el('announce').onclick=()=>dialog('Platform announcement','<p>This goes to all active sellers.</p><label>Message<input name="message" required maxlength="500"></label>','Send announcement',async(f,pop)=>{
  const result=await api('api/announce',{message:f.get('message')})
  pop.innerHTML='<h2>Announcement sent to '+result.count+' sellers</h2><button id="done">Close</button>'
  el('done').onclick=()=>pop.close()
})
el('newAdmin').onclick=()=>addAccount('Admin')
el('newSeller').onclick=()=>addAccount('Seller')
el('invite').onclick=()=>dialog('Invite user','<label>New username<input name="name" minlength="3" maxlength="48" required></label><p>Creates a single-use code for this username, valid for 24 hours. Share it privately.</p>','Create invitation',async(f,pop)=>{
  const data=await api('api/invite',{name:f.get('name')})
  pop.innerHTML='<h2>Invitation ready</h2><p>Use this code at the seller sign-up page with username <b>'+escapeText(f.get('name'))+'</b>.</p><label>Invitation code<input readonly value="'+escapeText(data.code)+'"></label><button id="done">Done</button>'
  el('done').onclick=()=>pop.close()
})
async function pricingPage(){
  const host=el('content')
  host.innerHTML='<article>Loading plans…</article>'
  const {plans,proposals,coupons,metrics,requests,features}=await api('api/pricing',{action:'list'})
  if(page!==7)return
  const limits={text:'AI text per hour',images:'Images per day',businesses:'Businesses',seats:'Employee seats',storage:'Storage in MB'}
  const price=n=>'₹'+(n/100).toLocaleString('en-IN')
  const money=n=>'₹'+(Number(n)/100).toLocaleString('en-IN')
  host.innerHTML='<div class="cards">'+[['Active terms',metrics.active],['Trials',metrics.trials],['Payment issues',metrics.failed],['Recurring MRR',money(metrics.mrr)],['Gross receipts',money(metrics.gross)],['Recorded refunds',money(metrics.refunds)]].map(([label,value])=>'<article>'+label+'<b>'+value+'</b></article>').join('')+'</div>'+
    '<article><h2>Billing requests</h2><p>MRR includes active recurring payments normalized monthly. Receipts and refunds are lifetime totals. Apply changes in Users → Billing before marking reviewed.</p>'+
    (requests.map(({name,kind,code,config:r},i)=>'<div class="row line">'+escapeText(name)+' · '+(kind==='refund'?'Refund '+escapeText(code):r.plan+' · '+r.cycle)+' · '+money(r.amount)+'<button data-reviewbill="'+i+'">'+(kind==='refund'?'Record completed refund':'Mark reviewed')+'</button><button data-denybill="'+i+'">Decline</button></div>').join('')||'No pending requests.')+'</article>'+
    '<article><div class="row"><h2>Subscription plans</h2><button class="primary" id="addPlan">New plan</button></div><p>Publishing updates limits immediately. Inactive plans keep existing access until expiry. Existing Razorpay agreements retain their prices.</p><p>Use Users → Billing for individual prices, trials and payments.</p></article><div class="cards">'+
    Object.entries(plans).map(([name,v])=>'<article><h2>'+name+'</h2><p>'+(v.active===false?'Inactive':'Active')+'</p>'+
      (name==='Free'?'₹0':v.monthly?price(v.monthly)+' / month · '+price(v.yearly)+' / year':'Draft rates · ₹'+proposals[name][0]+' / month · ₹'+proposals[name][1]+' / year')+
      Object.entries(limits).map(([k,label])=>line(label,v[k])).join('')+'<button data-editplan="'+name+'">Edit plan</button></article>').join('')+
    '</div><article><div class="row"><h2>Manual payment coupons</h2><button id="addCoupon">New coupon</button></div><p>Reusable until expiry. One discount per payment, applied after seller pricing.</p>'+
    Object.entries(coupons).map(([code,c])=>'<div class="row line">'+code+(c.auto?' · Automatic':'')+' · '+c.plan+' · '+c.percent+'% · '+(c.active?'Expires '+when(c.until):'Disabled')+(c.active?'<button data-disable="'+code+'">Disable</button>':'')+'</div>').join('')+'</article>'
  host.querySelectorAll('[data-reviewbill],[data-denybill]').forEach(b=>b.onclick=()=>{
    const accept=b.dataset.reviewbill!==undefined
    const {kind,code,config}=requests[b.dataset.reviewbill??b.dataset.denybill]
    const refund=accept&&kind==='refund'
    dialog(b.textContent,refund?'<p>Complete the refund externally first. This only records it and leaves access unchanged.</p><label>Refund reference<input required name="reference"></label>':'<p>This updates the request status only.</p>','Confirm',async(f,pop)=>{
      await api('api/pricing',{action:'resolve',kind,code,accept,created:config.created,reference:f.get('reference')})
      pop.close()
    })
  })
  function edit(name){
    const v=plans[name]||plans.Basic
    const prices=name&&proposals[name]
    dialog(name?'Edit '+name:'New plan',(name?'':'<label>Plan name<input required name="plan" pattern="[A-Z][A-Za-z0-9_\\-]{1,23}" placeholder="Starter"></label>')+
      (name==='Free'?'':['monthly','yearly'].map((k,i)=>'<label>INR · '+k+'<input required type="number" min="1" step=".01" name="'+k+'" value="'+(name&&v[k]?v[k]/100:prices?.[i]??'')+'"></label>').join('')+
      '<label><input type="checkbox" name="active" '+(!name||v.active!==false?'checked':'')+'> Active for new terms</label>')+
      (name==='Free'?'':'<label>Self-service trial days · 0 disables<input name="trialDays" type="number" min="0" max="90" required value="'+(name?v.trialDays||0:0)+'"></label>')+
      '<fieldset><legend>Included connections</legend>'+features.map(k=>'<label><input type="checkbox" name="feature" value="'+k+'" '+(!v.disabled?.includes(k)?'checked':'')+'> '+k+'</label>').join('')+'</fieldset>'+
      '<p>Set a limit to zero to disable that feature. At least one business is required.</p>'+
      Object.entries(limits).map(([k,label])=>'<label>'+label+'<input type="number" required min="'+(k==='businesses'?1:0)+'" max="1000000" name="'+k+'" value="'+v[k]+'"></label>').join(''),
      'Publish plan',async(f,pop)=>{
        const data={action:'plan',disabled:features.filter(k=>!f.getAll('feature').includes(k)),trialDays:Number(f.get('trialDays')),plan:name||f.get('plan'),create:!name,active:f.has('active'),monthly:f.get('monthly'),yearly:f.get('yearly')}
        for(const k in limits)data[k]=Number(f.get(k))
        await api('api/pricing',data)
        pop.close()
      })
  }
  el('addPlan').onclick=()=>edit()
  host.querySelectorAll('[data-editplan]').forEach(b=>b.onclick=()=>edit(b.dataset.editplan))
  host.querySelectorAll('[data-disable]').forEach(b=>b.onclick=()=>{
    const code=b.dataset.disable
    api('api/pricing',{...coupons[code],code,action:'coupon',days:1,active:false}).then(loadState).catch(error)
  })
  el('addCoupon').onclick=()=>dialog('New discount','<label>Code<input required name="code" minlength="3" maxlength="24"></label><label>Plan<select name="plan">'+Object.keys(plans).slice(1).map(n=>'<option>'+n+'</option>').join('')+'</select></label><label><input type="checkbox" name="auto"> Automatically apply to manual payments</label><label>Discount %<input type="number" required min="1" max="99" name="percent"></label><label>Valid days<input type="number" required min="1" max="365" value="30" name="days"></label>','Create coupon',async(f,pop)=>{
    const code=f.get('code').trim().toUpperCase()
    if(coupons[code])throw Error('Choose a unique code.')
    await api('api/pricing',{action:'coupon',auto:f.has('auto'),code,active:true,plan:f.get('plan'),percent:Number(f.get('percent')),days:Number(f.get('days'))})
    pop.close()
  })
}
async function showBilling(u){
  const target=u.id
  const data=await api('api/billing',{target,action:'summary'})
  const s=data.subscription
  const options=(items,value)=>items.map(x=>'<option '+(x===value?'selected':'')+'>'+x+'</option>').join('')
  const details='<p>Current plan · '+data.plan+'</p>'+(s?'<p>'+escapeText(s.status)+' · '+s.cycle+' · ends '+when(s.expires)+'<br>Next charge · '+when(s.renews)+'</p>':'')+
    Object.keys(data.used).map(k=>line(k,Number(data.used[k].toFixed(2))+' / '+data.limits[k])).join('')+
    '<h3>AI usage this month · IST</h3>'+data.usageAI.map(r=>line(r.kind+' · '+r.provider+' × '+r.count,'₹'+(r.total/100).toFixed(2))).join('')+
    '<h3>Payments</h3>'+ (data.payments.map(p=>'<p>'+when(p.paid)+' · ₹'+(p.amount/100).toFixed(2)+' · '+escapeText(p.invoice||p.payment)+'</p>').join('')||'<p>No payments recorded.</p>')+
    '<h3>Recent terms</h3>'+data.history.map(h=>'<p>'+when(h.created)+' · '+h.plan+' · '+h.cycle+' · '+escapeText(h.status)+'</p>').join('')
  if(s?.managed&&s.stopping){
    el('popup').innerHTML=details+'<p>Cancellation pending</p><button id="done">Close</button>'
    el('done').onclick=()=>el('popup').close()
    return el('popup').showModal()
  }
  dialog('Billing · '+u.name,details+(s?.managed?'<p>Managed by Razorpay. Cancellation stops renewal.</p>':
    '<label>Subscription plan<select name="plan">'+options(Object.keys(data.plans),data.plan)+'</select></label><label>Cycle<select name="cycle">'+options(['monthly','yearly'],s?.cycle)+'</select></label>'+
    '<label>Action<select name="operation"><option value="grant">Change plan immediately</option><option value="renew">Extend manual term</option><option value="override">Set seller price</option><option value="trial">Start one-time trial</option><option value="payment">Record payment and apply term</option></select></label>'+
    '<p id="quote"></p><div id="amountFields"><label>Amount in INR<input name="amount" type="number" step=".01" min="1"></label></div><div id="paymentFields"><label>Unique payment reference<input name="reference"></label><label>Coupon (optional)<input name="coupon"></label></div><label id="trialFields">Trial days<input type="number" name="days" min="1" max="90" value="14"></label><p>Changing plans replaces the current term. Payments extend matching manual terms. No money is collected here.</p>'),
    s?.managed?'Stop renewal':'Apply subscription',async(f,pop)=>{
      if(!confirm('Confirm subscription change for '+u.name+'?')){pop.querySelector('.primary').disabled=false;return}
      await api('api/billing',{target,action:s?.managed?'cancel':f.get('operation'),days:Number(f.get('days')),amount:f.get('amount'),reference:f.get('reference'),coupon:f.get('coupon')?.trim().toUpperCase(),plan:f.get('plan'),cycle:f.get('cycle')})
      pop.close()
    })
  if(!s?.managed){
    const form=el('popup').querySelector('form')
    const update=()=>{
      const f=new FormData(form),op=f.get('operation'),key=f.get('plan')+f.get('cycle')
      el('quote').textContent=(data.discounts[f.get('plan')]?data.discounts[f.get('plan')].percent+'% automatic manual discount · ':'')+(data.overrides[key]?'Seller rate':'Plan rate')+' · '+(data.offers[key]?'₹'+data.offers[key]/100:f.get('plan')==='Free'?'₹0':'Unpublished')+(op==='override'?' · Clear amount to remove override.':'')
      el('amountFields').hidden=!['payment','override'].includes(op)
      el('paymentFields').hidden=op!=='payment'
      el('trialFields').hidden=op!=='trial'
      form.elements.amount.value=''
      form.elements.coupon.value=''
    }
    form.querySelectorAll('select').forEach(b=>b.onchange=update)
    update()
  }
}
el('popup').onclose=()=>el('popup').replaceChildren()
el('content').onclick=async e=>{
  if(e.target.dataset.service){
    const name=e.target.dataset.service
    const active=!state.services[name].active
    const [label,description]=serviceInfo[name]
    if(!confirm((active?'Activate ':'Deactivate ')+label+'? '+description))return
    e.target.disabled=true
    try{
      await api('api/service',{name,active})
      await loadState()
      el('message').textContent=label+(active?' activated.':' deactivated.')
    }catch(err){error(err);e.target.disabled=false}
    return
  }
  if(e.target.dataset.domain!==undefined){
    const b=state.domains[e.target.dataset.domain]
    if(!confirm((b.approved?'Disable ':'Approve ')+b.hostname+' for '+b.name+'?'))return
    return api('api/domain',{id:b.id,hostname:b.hostname,approve:!b.approved}).then(loadState).catch(error)
  }
  if(e.target.dataset.review){
    const {review:decision,id:target}=e.target.dataset
    const u=state.users.find(x=>x.id===target)
    if(!confirm((decision==='approve'?'Approve access for ':'Permanently reject access for ')+u.name+'?'))return
    try{await api('api/review',{target,decision});await loadState()}catch(err){error(err)}
    return
  }
  const {user,action}=e.target.dataset
  if(action==='services')return sellerServices(state.users.find(x=>x.id===user)).catch(error)
  if(action==='billing')return showBilling(state.users.find(x=>x.id===user)).catch(error)
  if(action)return accountAction(state.users.find(x=>x.id===user),action).catch(error)
  const u=state.users.find(x=>x.id===e.target.dataset.edit)
  if(!u||!admin)return
  const options=(list,value)=>list.map(v=>'<option '+(v===value?'selected':'')+'>'+v+'</option>').join('')
  dialog('Manage '+u.name,'<label>Role<select name="role">'+options(['Seller','Admin','Auditor'],u.role)+'</select></label><p>Admins can only manage sellers they created and still have assigned to them. Assignment alone grants no admin access. Auditors can only view assigned sellers.</p><label id="assignment">Assigned to<select name="manager"><option value="">Unassigned</option>'+state.users.filter(x=>x.id!==u.id&&['Admin','Auditor'].includes(x.role)&&!x.suspended).map(x=>'<option value="'+x.id+'" '+(u.manager===x.id?'selected':'')+'>'+escapeText(x.name)+' · '+x.role+'</option>').join('')+'</select></label><label>Plan label<select name="plan">'+options(['Standard','Trial','Custom'],u.plan)+'</select></label><p>Labels do not start billing. Set a limit to zero to disable that AI feature.</p><label><input name="chatAccess" type="checkbox" '+(!u.blockChat?'checked':'')+'> Enable AI conversation and photo analysis</label><label><input name="imageAccess" type="checkbox" '+(!u.blockImages?'checked':'')+'> Enable image creation</label><label>Text and analysis requests per hour<input name="text" type="number" min="0" max="300" required value="'+u.text+'"></label><label>Image requests per day<input name="images" type="number" min="0" max="50" required value="'+u.images+'"></label><label><input type="checkbox" name="suspended" '+(u.suspended?'checked':'')+'> Suspend account</label><p>Saving signs this user out on every device.</p>','Save access',async(f,pop)=>{
    await api('api/account',{target:u.id,role:f.get('role'),manager:f.get('role')==='Seller'?f.get('manager'):'',plan:f.get('plan'),blockChat:!f.has('chatAccess'),blockImages:!f.has('imageAccess'),text:Number(f.get('text')),images:Number(f.get('images')),suspended:f.has('suspended')})
    pop.close()
  })
  const role=el('popup').querySelector('[name=role]')
  role.onchange=()=>{el('assignment').hidden=role.value!=='Seller'}
  role.onchange()
}
el('nav').onclick=e=>{if(e.target.dataset.tab!==undefined){page=Number(e.target.dataset.tab);if(page===5)loadState();else render()}}
el('refresh').onclick=loadState
el('exit').onclick=async()=>{try{await api('logout',{});location.replace('/super-admin')}catch(e){error(e)}}
setTimeout(()=>location.replace('/super-admin'),1800000)
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
loadState()

let lastFeed
async function updateEvents(changed=false){
  const feed=el('recentEvents')
  if(!feed||document.hidden||(!changed&&lastFeed===feed))return
  if(changed)feed.innerHTML='<h2>Loading activity…</h2>'
  const creator=el('eventAdmin')?.value
  const ticket={}
  feed.ticket=ticket
  lastFeed=feed
  try{
    const {events}=await api('api/events',creator?{creator}:undefined)
    if(feed.isConnected&&feed.ticket===ticket){
      if(!creator)state.events=events
      feed.outerHTML=activity(page===2?100:6,events)
    }
  }catch{
    if(feed.isConnected&&feed.ticket===ticket)feed.querySelector('h2').textContent='Recent activity · reconnecting…'
  }finally{if(feed.ticket===ticket&&lastFeed===feed)lastFeed=null}
}
setInterval(updateEvents,10000)
setInterval(async()=>{
  if(!admin||document.hidden||el('popup').open)return
  try{
    const {count}=await api('api/request-count')
    const tab=document.querySelector('[data-tab="5"]')
    if(tab)tab.textContent='Requests ('+count+')'
    if(page===5&&count!==state.users.filter(u=>u.review==='waiting').length)await loadState()
  }catch{}
},15000)
