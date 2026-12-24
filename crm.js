'use strict'
const crm=(()=>{
  const fields=['ID','Name','Email','Phone','Tags','Discount','FollowUp','Notes']
  const key=r=>JSON.stringify([r.Marketplace,r['Order ID']])
  const date=s=>!s||(/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s)
  const validID=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(id)
  function validate(x){
    if(x===undefined)return true
    if(!Array.isArray(x?.people)||!Array.isArray(x.links)||!Array.isArray(x.cases))return false
    const ids=new Set(),orders=new Set()
    for(const p of x.people){
      if(!validID(p?.ID)||ids.has(p.ID)||!fields.every(k=>typeof p[k]==='string'&&p[k].length<=(k==='Notes'?3000:200)))return false
      if(!p.Name.trim()||!date(p.FollowUp)||p.Email&&!/^[^\s@?&#%:]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(p.Email)||p.Phone&&!/^\+?[1-9]\d{6,14}$/.test(p.Phone)||p.Discount&&(!/^\d{1,3}(\.\d{1,2})?$/.test(p.Discount)||Number(p.Discount)>100))return false
      ids.add(p.ID)
    }
    for(const l of x.links){
      if(!ids.has(l?.id)||typeof l.order!=='string'||orders.has(l.order))return false
      orders.add(l.order)
    }
    return x.cases.every(c=>ids.has(c?.id)&&['Complaint','Return'].includes(c.kind)&&typeof c.note==='string'&&c.note.trim()&&c.note.length<=1000&&typeof c.day==='string'&&c.day&&date(c.day)&&typeof c.closed==='boolean'&&(!c.order||x.links.some(l=>l.id===c.id&&l.order===c.order)))
  }
  function merge(data,people=[],links=[]){
    const old=data.crm||{people:[],links:[],cases:[]}
    const x={people:[...old.people],links:[...old.links],cases:[...old.cases]}
    const ids=new Set(x.people.map(p=>p.ID)),assigned=new Map(x.links.map(l=>[l.order,l.id]))
    for(const p of people){
      if(ids.has(p.ID))throw Error('Duplicate customer ID. Edit existing customers individually.')
      ids.add(p.ID)
      x.people.push(p)
    }
    for(const l of links){
      if(assigned.has(l.order)&&assigned.get(l.order)!==l.id)throw Error('Conflicting customer IDs for one order.')
      if(!ids.has(l.id)){
        x.people.push(Object.assign(Object.fromEntries(fields.map(k=>[k,''])),{ID:l.id,Name:l.id}))
        ids.add(l.id)
      }
      if(!assigned.has(l.order))x.links.push(l)
      assigned.set(l.order,l.id)
    }
    return checked(data,x)
  }
  function checked(data,x){
    if(!validate(x))throw Error('Check ID, name, email, international phone, dates, text lengths and discount (0–100).')
    if(new Blob([JSON.stringify({...data,crm:x})]).size>3900000)throw Error('Workspace full. Reduce the import size.')
    return x
  }
  function analyze(data){
    const x=data.crm||{people:[],links:[],cases:[]}
    const customers=x.people.map((p,i)=>({p,i,lines:[],orders:new Set(),value:0n,open:0}))
    const byId=new Map(customers.map(c=>[c.p.ID,c]))
    const links=new Map(x.links.map(l=>[l.order,byId.get(l.id)]))
    const free=new Map()
    for(const r of data.orders||[]){
      const k=key(r),c=links.get(k)
      if(!c){free.set(k,r);continue}
      c.lines.push(r)
      if(r.Status==='Delivered'){
        c.orders.add(k)
        c.value+=BigInt(Math.round(Number(r['Unit price'])*100))*BigInt(r.Quantity)
      }
    }
    for(const t of x.cases)if(!t.closed)byId.get(t.id).open++
    return {customers,free}
  }
  const money=v=>'₹'+(v/100n).toLocaleString('en-IN')+'.'+String(v%100n).padStart(2,'0')
  const writable=()=>!hosted||!cloud.viewer
  const due=p=>p.FollowUp&&p.FollowUp<=today()
  function reminder(){
    const n=d.crm?.people.filter(due).length
    return n?'<article class="row wrap" style="margin:14px 0"><b>Customer follow-ups due · '+n+'</b>'+button('Review follow-ups',"go(15,\'Follow-ups due\')")+'</article>':''
  }
  function view(){
    const {customers:a,free}=analyze(d)
    const metrics=[['Customers',a.length],['Repeat buyers',a.filter(c=>c.orders.size>1).length],['Delivered value',money(a.reduce((s,c)=>s+c.value,0n))],['Follow-ups due',a.filter(c=>due(c.p)).length],['Open cases',a.reduce((s,c)=>s+c.open,0)]]
    return '<div class="cvAnalytics"><div style="display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(145px,1fr))">'+metrics.map(([label,v])=>'<article><small>'+label+'</small><h2 style="overflow-wrap:anywhere">'+v+'</h2></article>').join('')+'</div><article><div class="row wrap"><h2>Customer directory</h2><div class="flex wrap">'+(writable()?button('Import customers','crm.upload()')+button('Export CSV','crm.exportData()')+button('Add customer','crm.edit()','primary'):'Read only')+'</div></div><p>Lifetime value counts delivered sales only. Repeat buyers have at least two delivered orders. '+free.size+' unlinked orders.</p><div class="flex wrap"><input aria-label="Find customer" placeholder="Name, ID, contact or tag" value="'+E(q)+'" oninput="q=this.value;crm.refresh()"><select aria-label="Customer segment" onchange="filter=this.value;crm.refresh()">'+opt(['Prospects','First purchase','Repeat buyers','Follow-ups due','Open cases'],filter,'All customers')+'</select></div><div id="customerRows" class="scroll">'+rows(a)+'</div></article></div>'
  }
  function rows(a){
    const list=a.filter(({p,orders,open})=>(!filter||({'Prospects':!orders.size,'First purchase':orders.size===1,'Repeat buyers':orders.size>1,'Follow-ups due':due(p),'Open cases':open})[filter])&&[p.ID,p.Name,p.Email,p.Phone,p.Tags].join(' ').toLowerCase().includes(q.toLowerCase()))
    return list.length?'<table><thead><tr><th>Customer</th><th>Tags</th><th>Orders</th><th>Lifetime value</th><th>Discount</th><th>Follow-up</th><th>Cases</th></tr></thead><tbody>'+list.map(({p,i,orders,value,open})=>'<tr><td>'+button(E(p.Name),'crm.open('+i+')')+'<small>'+E(p.ID)+'</small></td><td>'+E(p.Tags||'—')+'</td><td>'+orders.size+'</td><td>'+money(value)+'</td><td>'+(p.Discount||0)+'%</td><td>'+(due(p)?'Due · ':'')+E(p.FollowUp||'—')+'</td><td>'+open+'</td></tr>').join('')+'</tbody></table>':'<p>No matching customers. Add a profile or import orders with a Customer ID.</p>'
  }
  function commit(x){
    if(!writable())return
    d.crm=checked(d,x)
    modal.close()
    save()
  }
  function form(title,content,label,handle){
    show(title,'<form id="crmForm">'+content+'<p role="alert"></p><button class="primary">'+label+'</button></form>')
    const f=document.getElementById('crmForm')
    f.onsubmit=async e=>{
      e.preventDefault()
      const workspace=d
      try{await handle(Object.fromEntries(new FormData(f)),()=>workspace===d&&f.isConnected&&modal.open)}
      catch(err){f.querySelector('[role=alert]').textContent=err.message}
    }
  }
  function edit(i){
    const p=d.crm?.people[i]||{}
    const labels=['Customer ID','Customer name','Email','Phone with country code','Tags','Discount %','Follow-up date','Notes']
    form('Customer details','<p>Use a unique ID across this business. Discounts are for manual quotes and leave order totals unchanged.</p>'+fields.map((k,j)=>'<label>'+labels[j]+(k==='Notes'?'<textarea name="Notes" maxlength="3000">'+E(p.Notes)+'</textarea>':'<input name="'+k+'" type="'+(k==='FollowUp'?'date':k==='Email'?'email':'text')+'" maxlength="200" value="'+E(p[k])+'" '+(j<2?'required ':'')+(j===0&&p.ID?'readonly':'')+'>')+'</label>').join(''),'Save customer',v=>{
      for(const k of fields)v[k]=v[k].trim()
      if(!p.ID)return commit(merge(d,[v]))
      const x=structuredClone(d.crm)
      x.people[i]=v
      commit(x)
    })
  }
  function open(i){
    const {customers,free}=analyze(d),{p,lines,value}=customers[i]
    const choices=[...free.keys()]
    const labels=new Map(lines.map(r=>[key(r),r.Marketplace+' · '+r['Order ID']]))
    const action=writable()
    show(p.Name,'<p>'+E(p.ID)+' · '+E(p.Tags)+' · '+(p.Discount||0)+'% manual discount</p><div class="flex wrap">'+(action?button('Edit customer','crm.edit('+i+')'):'')+
      (p.Email?'<a href="mailto:'+E(encodeURIComponent(p.Email).replace('%40','@'))+'">'+E(p.Email)+'</a> ':'')+
      (p.Phone?'<a rel="noopener noreferrer" target="_blank" href="https://wa.me/'+p.Phone.replace('+','')+'">WhatsApp '+E(p.Phone)+'</a>':'')+'</div><p style="white-space:pre-wrap;overflow-wrap:anywhere">'+E(p.Notes)+'</p><p>Follow-up · '+E(p.FollowUp||'None')+'</p>'+(p.Discount&&Number(p.Discount)>0?'<label>Quote amount in INR<input type="number" id="crmQuote" min="0" max="999999999" step=".01"></label><p id="crmPrice" aria-live="polite"></p>':'')+'<h3>Purchase history · '+money(value)+'</h3>'+
      lines.slice().sort((a,b)=>b.Date.localeCompare(a.Date)).map(r=>'<p>'+E([r.Date,labels.get(key(r)),r.SKU,r.Status,r.Quantity+' × ₹'+r['Unit price']].join(' · '))+'</p>').join('')+
      (action&&choices.length?'<label>Unlinked order<select id="crmOrder">'+choices.map((k,j)=>'<option value="'+j+'">'+E(JSON.parse(k).join(' · '))+'</option>').join('')+'</select></label><button id="linkCustomer">Link order</button>':'')+
      '<h3>Complaints and returns</h3>'+d.crm.cases.map((c,j)=>c.id===p.ID?'<p>'+E([c.day,c.kind,c.closed?'Closed':'Open',labels.get(c.order),c.note].filter(Boolean).join(' · '))+' '+(action?button(c.closed?'Reopen':'Resolve','crm.toggle('+j+')'):'')+'</p>':'').join('')+
      (action?button('New case','crm.issue('+i+')'):''))
    const quote=document.getElementById('crmQuote')
    if(quote)quote.oninput=()=>{
      const paise=quote.checkValidity()?BigInt(Math.round((quote.valueAsNumber||0)*100)):0n
      document.getElementById('crmPrice').textContent=quote.value&&quote.checkValidity()?'After '+p.Discount+'% discount · '+money((paise*BigInt(10000-Math.round(Number(p.Discount)*100))+5000n)/10000n):'Enter a valid amount.'
    }
    const link=document.getElementById('linkCustomer')
    if(link)link.onclick=()=>{const order=choices[document.getElementById('crmOrder').value];if(confirm('Link '+JSON.parse(order).join(' · ')+' to '+p.Name+'?'))commit(merge(d,[],[{order,id:p.ID}]))}
  }
  function issue(i){
    const {p,lines}=analyze(d).customers[i]
    const orders=[...new Set(lines.map(key))]
    form('New case','<p>Tracking only. Stock, refunds and orders stay unchanged.</p><label>Type<select name="kind"><option>Complaint</option><option>Return</option></select></label><label>Order<select name="order"><option value="">General</option>'+orders.map(k=>'<option value="'+E(k)+'">'+E(JSON.parse(k).join(' · '))+'</option>').join('')+'</select></label><label>Details<textarea required maxlength="1000" name="note"></textarea></label>','Save case',v=>commit({...d.crm,cases:[...d.crm.cases,{...v,id:p.ID,day:today(),closed:false}]}))
  }
  function upload(){
    form('Import customers','<p>New IDs only. Use the template headers and YYYY-MM-DD for dates.</p><button type="button" id="crmSample">Download template</button><label>CSV file<input required name="file" type="file" accept=".csv"></label>','Import',async({file},current)=>{
      if(file.size>3900000)throw Error('File too large.')
      const [header,...rows]=csvRows(await file.text())
      if(!current())return
      if(!rows.length||JSON.stringify(header)!==JSON.stringify(fields)||rows.some(r=>r.length!==fields.length))throw Error('Use the template with at least one customer.')
      const people=rows.map(r=>Object.fromEntries(fields.map((k,j)=>[k,r[j].replace(/^'(?=[=+@-])/,'')])))
      const x=merge(d,people)
      if(confirm('Add '+people.length+' customers?'))commit(x)
    })
    document.getElementById('crmSample').onclick=()=>download('customers-template.csv',makeCSV([fields]))
  }
  return {reminder,view,edit,open,issue,upload,validate,merge,key,
    toggle(j){const x=structuredClone(d.crm);x.cases[j].closed=!x.cases[j].closed;commit(x)},
    refresh(){document.getElementById('customerRows').innerHTML=rows(analyze(d).customers)},
    exportData(){if(writable())download('customers.csv',makeCSV([fields,...(d.crm?.people||[]).map(p=>fields.map(k=>p[k]))]))},
    analyze}
})()
if(typeof module!=='undefined')module.exports=crm
