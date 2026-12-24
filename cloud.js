const cloud={
  selection:window.portalId||location.hash.match(/^#business-([1-9]\d{0,17})$/)?.[1]||'',
  imageUrl(url){url=url.slice(url.lastIndexOf('/api/images/'));return this.selection?url+'?business='+this.selection:url},
  pending:0, failed:false, queue:Promise.resolve(), status:'Saved',
  async request(url,options={}){
    const response=await fetch(url,{...options,headers:{'X-Comvayu':'1',...(this.selection?{'X-Business':this.selection}:{}),...options.headers}})
    const data=await response.json().catch(()=>{throw Object.assign(Error('Server response unavailable (HTTP '+response.status+'). Please retry.'),{status:response.status})})
    if(!response.ok)throw Object.assign(Error(data.error),{status:response.status})
    return data
  },
  async start(){
    let state
    try{state=await this.request('/api/workspace')}
    catch(e){
      if(!this.selection||window.portalId)throw e
      history.replaceState(null,'','/')
      this.selection=''
      state=await this.request('/api/workspace')
      alert('That business is unavailable. Opening your own business.')
    }
    this.applyTheme(state.theme)
    this.domain=state.domain
    this.business=state.business||{name:'My business',role:'Owner',owner:state.name}
    this.viewer=this.business.role==='Viewer'
    if(this.viewer)this.original=JSON.stringify(state.data||{1:[],2:[],3:[],4:[],6:[],7:[],history:[]})
    if(!window.portalId)this.request('/api/businesses').then(({businesses})=>{
      this.invitations=businesses.filter(b=>!b.accepted).length
      this.update()
    }).catch(()=>{})
    this.markets=state.marketplaces
    this.syncError=state.syncError
    this.name=state.name
    this.refreshCount()
    this.revision=state.revision
    return state.data||{1:[],2:[],3:[],4:[],6:[],7:[],history:[]}
  },
  update(){
    const badge=document.getElementById('invitationCount')
    if(badge)badge.textContent=this.invitations?' · '+this.invitations+' pending':''
    const label=document.querySelector('#sync')
    if(label)label.textContent=this.failed?'Unsaved':this.pending?'Saving…':'Saved'
  },
  save(data){
    if(this.viewer)return
    const frozen=JSON.stringify(data)
    this.pending++
    this.update()
    this.queue=this.queue.then(async()=>{
      if(this.failed)return
      const result=await this.request('/api/workspace',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{"revision":"'+this.revision+'","data":'+frozen+'}'})
      this.revision=result.revision
      this.refreshCount()
    }).catch(e=>{
      this.failed=true
      this.error=e.message
      this.recover()
    }).finally(()=>{this.pending--;this.update()})
  },
  recover(){
    show('Changes not saved','<p>'+E(this.error)+'</p><p>Download a copy of your records before reloading. Your latest edits are only in this tab.</p><br>'+button('Download records',"download('COMVAYU-unsaved.json',JSON.stringify(d))")+'<br>'+button('Reload workspace','location.reload()'))
  },
  account(){
    if(this.failed)return this.recover()
    if(window.portalId)return show('Workspace settings','<p>'+E(this.business.name)+' · '+E(this.business.role)+'</p>'+button('Manage uploaded images','cloud.images()')+'<br>'+button('Sign out','cloud.logout()'))
    show('Workspace settings','<p>Signed in as <b>'+E(this.name)+'</b>. Images are private and stored separately from exported records.</p><br>'+(matchMedia('(display-mode: standalone)').matches||navigator.standalone?'':'<button type="button" data-install>Install COMVAYU</button><br>')+(this.domain?button('Get portal code','cloud.portalCode()')+'<br>':'')+(this.business.role==='Owner'?button('Branding and domain','cloud.branding()')+'<br>'+button('API and integrations','cloud.integrations()')+'<br>':'')+button('Billing and usage','cloud.billing()')+'<br>'+button('Businesses and team','cloud.teams()')+'<br>'+button('Export records as JSON',"download('COMVAYU.json',JSON.stringify(d))")+(this.viewer?'':'<br>'+button('Import records from this browser','cloud.importLocal()')+'<p>Import is available in an empty workspace. It leaves the original browser copy intact.</p>')+'<br>'+button('Manage uploaded images','cloud.images()')+'<br>'+button('Security and activity','cloud.security()')+'<br>'+button('Sign out','cloud.logout()'))
  },
  async security(){
    await this.queue
    if(this.failed)return this.recover()
    show('Security and activity','<p>Changing your password or revoking sessions signs you out on every device. Save any open edits first.</p><div class="flex wrap">'+button('Change password','cloud.securityForm(true)')+button('Sign out everywhere','cloud.securityForm(false)')+'</div><p id="backupHealth"></p><h3>Recent activity</h3><p>Latest 100 events · IST · 90-day retention</p><div id="accountEvents" role="status">Loading…</div>')
    const box=document.getElementById('accountEvents')
    try{
      const {events,backup}=await this.request('/api/activity')
      if(!box.isConnected)return
      document.getElementById('backupHealth').textContent='Application backup · '+backup.state+(backup.verified?' · '+new Date(backup.verified).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST':'')
      box.innerHTML=events.map(row=>'<p>'+E(row.event)+'<small>'+E(new Date(row.occurred).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))+'</small></p>').join('')||'No activity recorded yet.'
    }catch(e){box.textContent=e.message}
  },
  securityForm(change){
    show(change?'Change password':'Sign out everywhere','<form id="securityForm"><label>Current password<input name="current" type="password" autocomplete="current-password" minlength="12" maxlength="256" required></label>'+
      (change?'<label>New password<input name="next" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label><label>Confirm new password<input name="repeat" type="password" autocomplete="new-password" required></label>':'')+
      '<p role="status"></p><button class="primary" type="submit">'+(change?'Change password and sign out':'Revoke all sessions')+'</button></form>')
    const form=document.getElementById('securityForm'),status=form.querySelector('[role=status]'),submit=form.querySelector('button')
    form.onsubmit=async e=>{
      e.preventDefault()
      const {current,next,repeat}=Object.fromEntries(new FormData(form))
      if(change&&next!==repeat){status.textContent='New passwords do not match.';return}
      submit.disabled=true
      try{
        await this.request('/api/security/'+(change?'password':'revoke'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({current,next})})
        form.reset()
        location.replace('/')
      }catch(err){status.textContent=err.message;submit.disabled=false}
    }
  },

  importLocal(){
    if(d.orders?.length||[1,2,3,4,6,7].some(n=>d[n].length))return alert('This workspace already contains records.')
    try{
      const local=JSON.parse(localStorage['comvayu.v2']||'null') || (localStorage['comvayu.v1']?migrate(JSON.parse(localStorage['comvayu.v1'])):null)
      if(!local)return alert('No COMVAYU records found on this browser and site.')
      if(confirm('Copy '+local[1].length+' products and their related records into '+this.name+'?'+(local.demo?' This includes sample data.':''))){
        d=local;modal.close();save()
      }
    }catch{alert('Unable to import this browser copy.')}
  },

  async images(){
    await this.queue
    if(this.failed)return this.recover()
    try{
      const files=await this.request('/api/images'), records=JSON.stringify(d)
      const used=files.reduce((total,f)=>total+f.bytes,0)
      show('Private images','<p>'+(used/1048576).toFixed(2)+' MB used in this business. Select an image to view or save a copy.</p>'+files.map((f,i)=>{
        const url=this.imageUrl('/api/images/'+f.id)
        return '<div class="row" style="margin-top:12px"><a target="_blank" rel="noopener" href="'+url+'"><img loading="lazy" style="width:74px;height:66px;object-fit:cover" alt="Image '+(i+1)+'" src="'+url+'"></a><small>'+Math.ceil(f.bytes/1024)+' KB</small>'+(records.includes(f.id)?'In use':this.viewer?'':button('Delete unused','cloud.removeImage('+i+')'))+'</div>'
      }).join(''))
      this.files=files
    }catch(e){alert(e.message)}
  },
  async removeImage(i){
    if(!confirm('Permanently remove this unused upload?'))return
    try{
      await this.request('/api/images/'+this.files[i].id,{method:'DELETE',headers:{'If-Match':this.revision}})
      await this.images()
    }catch(e){alert(e.message)}
  },
  async logout(){
    await this.queue
    if(this.failed)return this.recover()
    try{await this.request('/api/logout',{method:'POST'});location.replace('/')}catch(e){alert(e.message)}
  },
  async upload(input){
    const file=input.files[0],form=input.form
    if(!file)return
    const note=form.querySelector('[role=status]')
    if(file.size>5242880){note.textContent='Choose an image under 5 MB.';return}
    input.disabled=true
    note.textContent='Uploading…'
    const saveButton=modal.querySelector('.primary')
    saveButton.disabled=true
    try{
      await this.queue
      const result=await this.request('/api/images',{method:'POST',headers:{'If-Match':this.revision},body:file})
      form.elements['Image link'].value=location.origin+result.url
      note.textContent='Uploaded. Save this record to attach the image.'
      form.querySelector('img').src=this.imageUrl(result.url)
    }catch(e){note.textContent=e.message}
    finally{input.disabled=saveButton.disabled=false}
  }
}
window.addEventListener('beforeunload',e=>{if(cloud.pending||cloud.failed){e.preventDefault();e.returnValue=''}})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})

cloud.assistant=async function(n,id){
  const form=editor, box=promptBox
  box.innerHTML='<div class="note">Checking AI services…</div>'
  box.scrollIntoView({block:'nearest'})
  let settings
  try{settings=await this.request('/api/ai')}catch(e){box.textContent=e.message;return}
  if(!box.isConnected)return
  const tasks=n===4?{photo:'Improve photo prompt',image:'Generate concept image'}:
    {listing:'Write title and description',pricing:'Recommend a price',keywords:'Suggest keywords',quality:'Review listing quality',competitor:'Compare competitors',growth:'Plan a sales experiment'}
  box.innerHTML='<div class="note"><h2>AI assistant</h2><label>Task<select>'+Object.entries(tasks).map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join('')+'</select></label><p></p><label>Review details to send<textarea rows="6" maxlength="2600"></textarea></label><button type="button" class="primary">Generate draft</button><div role="status" aria-live="polite"></div></div>'
  const select=box.querySelector('select'), note=box.querySelector('p'), input=box.querySelector('textarea'), run=box.querySelector('button'), output=box.querySelector('[role=status]')
  const fields=(obj,keys)=>keys.filter(k=>obj[k]).map(k=>k+': '+String(obj[k]).slice(0,330)).join('\n')
  function configure(){
    const r=Object.fromEntries(new FormData(form)),p=n===4?ref(r):r
    const task=select.value, image=task==='image'
    const peers=d[2].filter(x=>id&&x['Product reference']===id).slice(0,3)
    let info=fields(p,['Product','Marketplace','Category','Material','Color','Size','Attributes','Keyword'])
    if(n===4)info+='\n'+fields(r,['Shot','Brief','Guidelines','Prompt'])
    else if(task!=='listing')info+='\n'+fields(p,['Title','Description'])
    if(['competitor','growth'].includes(task)){
      info+='\n'+fields(p,['Price'])+'\n'+peers.map(x=>'Competitor · '+fields(x,['Listing title','Price','Attributes','Keywords'])).join('\n')
    }
    let blocked=false
    if(task==='pricing'){
      const valid=v=>/^\d{1,8}(\.\d{1,2})?$/.test(String(v??'').trim())
      blocked=!valid(r.Price)||!+r.Price||!valid(r.Cost)||!valid(r.Fees)
      info=blocked?'Enter price, cost and fees in INR first. Use 0 for no fees.':pricePlan(r,id)
    }
    input.value=(image&&r.Prompt?r.Prompt:info).trim().slice(0,2600)
    note.textContent=image?(settings.image?(settings.imageQuote?.provider||'Cloudflare Workers AI')+' · '+(settings.globalAI?'Included on Free.':'Usage charges may apply.')+' Only the text below is sent. Review the concept for accuracy before use.':'Image generation is unavailable. Contact your administrator.'):('AI · '+settings.model+' · Verify facts and marketplace requirements before saving.')
    run.disabled=image?!settings.image:!settings.text
    if(task==='competitor'&&!peers.length){note.textContent='Save this product and add a linked competitor first.';run.disabled=true}
    if(task==='pricing'){
      run.disabled=blocked||!settings.text
      note.textContent='Review the calculated price below. AI can explain the trade-offs. No store prices will change.'+(!settings.text?' Private AI is offline.':'')
    }
    run.textContent=image?'Generate image':'Generate draft'
    output.replaceChildren()
  }
  select.onchange=configure
  configure()
  run.onclick=async()=>{
    const task=select.value, image=task==='image'
    if(!input.value.trim()){output.textContent='Add product details first.';return}
    const quote=settings[image?'imageQuote':'textQuote']
    if(image&&quote?.provider!=='OpenAI'&&input.value.length>2048){output.textContent='Shorten the image prompt to 2,048 characters.';return}
    if(!consentAI(quote,image,settings.globalAI))return
    run.disabled=select.disabled=input.disabled=true
    output.textContent='Generating… You can close the editor to discard the result.'
    try{
      await this.queue
      if(this.failed)throw Error('Resolve unsaved changes first.')
      const result=await this.request('/api/ai',{method:'POST',headers:{'Content-Type':'application/json','If-Match':this.revision},body:JSON.stringify({task,input:input.value,confirmed:image||!!quote,...quote})})
      if(!box.isConnected||!modal.open)return
      const apply=document.createElement('button')
      apply.type='button'
      output.textContent='Review the draft before using it.'
      if(image){
        const preview=document.createElement('img')
        preview.src='data:image/jpeg;base64,'+result.image
        preview.style='display:block;width:100%;margin:12px 0'
        preview.alt='Generated concept'
        output.append(preview)
        apply.textContent='Upload to private storage'
        apply.onclick=async()=>{
          apply.disabled=true
          const bytes=Uint8Array.from(atob(result.image),c=>c.charCodeAt(0))
          const file=form.querySelector('input[type=file]')
          const dt=new DataTransfer()
          dt.items.add(new File([bytes],'concept.jpg',{type:'image/jpeg'}))
          file.files=dt.files
          await this.upload(file)
          apply.disabled=false
          form.querySelector('[role=status]').scrollIntoView({block:'nearest'})
        }
      }else{
        const edits={}
        for(const [key,value] of Object.entries(result.draft)){
          const label=document.createElement('label'), field=document.createElement('textarea')
          label.textContent=key
          field.value=value
          edits[key]=field
          label.append(field)
          output.append(label)
        }
        const use={listing:['Title','Description'],keywords:['Primary keyword'],photo:['Prompt']}[task]
        if(use){
          apply.textContent=task==='keywords'?'Use primary keyword':'Use in editor'
          apply.onclick=()=>{
            const targets=use.map(key=>form.elements[key==='Primary keyword'?'Keyword':key])
            if(targets.some(f=>f.value)&&!confirm('Replace the corresponding fields in this editor?'))return
            targets.forEach((f,i)=>f.value=edits[use[i]].value)
            if(n===1)form.elements['Policy review'].value='Pending'
            targets[0].focus()
          }
        }else{
          apply.textContent='Copy recommendations'
          apply.onclick=async()=>{
            try{await navigator.clipboard.writeText(Object.entries(edits).map(([k,v])=>k+': '+v.value).join('\n'));apply.textContent='Copied'}
            catch{apply.textContent='Select and copy the text above'}
          }
        }
      }
      output.append(apply)
      output.scrollIntoView({block:'nearest'})
    }catch(e){output.textContent=e.message}
    finally{run.disabled=select.disabled=input.disabled=false}
  }
  box.scrollIntoView({block:'nearest'})
}

function consentAI(quote,image,globalAI=false){
  if(quote===false){alert('This AI service is inactive.');return false}
  if(quote)return confirm('Send this request and any attached photo to '+quote.provider+'? Successful result fee: ₹'+(quote.paise/100).toFixed(2)+' for the seller. Provider charges may also apply.')
  if(globalAI)return !image||confirm('Generate one image with Cloudflare? Included on Free.')
  return !image||confirm('Generate one image with Cloudflare? Usage charges may apply.')
}
cloud.openStudio=function(batch=false){
  show(batch?'Image studio':'AI assistant',`
    <form id="studio">
      <label class="pick">
        <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Upload product image">
        <img hidden alt="Product preview">
        <b>Upload product image</b>
        <small>JPEG, PNG or WebP · up to 5 MB</small>
      </label>
      <button type="button" class="link" data-skip>Generate an image from text instead</button>
      <div hidden data-options>
        <h2>What would you like AI to do?</h2>
        <label>Task<select required>
          <option value="">Choose a task</option>
          <option value="listing">Write title and description</option>
          <option value="keywords">Suggest keywords</option>
          <option value="quality">Review listing quality</option>
          <option value="competitor">Compare competitors</option>
          <option value="growth">Plan a sales experiment</option>
          <option value="direct">Generate images directly</option>
          <option value="photo">Write a photo prompt</option>
          <option value="image">Generate a product image</option>
          <option value="custom">Ask a custom question</option>
        </select></label>
        <label data-count hidden>How many images do you want?<input type="number" min="1" max="6" value="1" required></label><label>Instructions<textarea maxlength="2200" placeholder="Add marketplace, verified facts or a question"></textarea></label>
        <p data-direct hidden></p><button class="primary" type="submit" disabled>AI prompt</button>
      </div>
      <output role="status"></output>
      <div data-result></div>
    </form>`)
  const form=modal.querySelector('#studio'), el=s=>form.querySelector(s)
  const file=el('input'),preview=el('img'),options=el('[data-options]'),task=el('select'),query=el('textarea')
  const skip=el('[data-skip]'),send=el('.primary'),status=el('output'),result=el('[data-result]')
  let photo, original,loading=false
  const examples={
    listing:'Write a title and description for Meesho using visible details.',
    keywords:'Suggest search phrases grouped by buyer intent.',
    quality:'Review the product photo and list facts I should verify.',
    competitor:'',growth:'Suggest one experiment to improve the listing.',
    photo:'Write a studio photography prompt for this product.',
    image:'Keep the same product, color and shape. Use a clean white studio background and soft natural shadows.',
    custom:''
  }
  function ready(){
    status.textContent=''
    result.replaceChildren()
    options.hidden=false
    skip.hidden=!photo
    el('.pick b').textContent=photo?'Replace product image':'Upload product image'
    task.value=photo?(batch?'direct':''):'image'
    task.disabled=!photo
    task.onchange()
  }
  task.onchange=()=>{
    const direct=task.value==='direct'
    query.parentElement.hidden=direct
    el('[data-direct]').hidden=!direct
    const multi=direct||['photo','image'].includes(task.value)
    el('[data-count]').hidden=!multi
    count.disabled=!multi
    send.textContent=multi?(task.value==='photo'?'Analyze product & draft prompts':'Review image prompts'):'AI prompt'
    send.disabled=!task.value
    query.value=task.value==='image'&&!photo?'':examples[task.value]||''
    query.placeholder=task.value==='competitor'?'Paste competitor listing details to compare':task.value==='image'?'Describe the product and scene':'Enter your question or instructions'
    query.required=!direct
    if(direct)loadDirect()
    result.replaceChildren()
    status.textContent=''
  }
  skip.onclick=()=>{
    original=photo=null
    file.value=''
    preview.hidden=true
    preview.removeAttribute('src')
    ready()
    query.focus()
  }
  file.onchange=async()=>{
    const f=file.files[0]
    if(!f)return
    file.disabled=skip.disabled=true
    options.hidden=preview.hidden=true
    result.replaceChildren()
    photo=original=null
    status.textContent='Preparing photo…'
    try{
      if(!['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>5242880)throw Error()
      const bitmap=await createImageBitmap(f)
      try{
        const canvas=document.createElement('canvas')
        const ctx=canvas.getContext('2d')
        const resize=limit=>{
          const ratio=Math.min(1,limit/Math.max(bitmap.width,bitmap.height))
          canvas.width=Math.max(1,Math.round(bitmap.width*ratio))
          canvas.height=Math.max(1,Math.round(bitmap.height*ratio))
          ctx.fillStyle='white'
          ctx.fillRect(0,0,canvas.width,canvas.height)
          ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
          return canvas.toDataURL('image/jpeg',0.88)
        }
        preview.src=resize(896)
        original=preview.src.split(',')[1]
        // Keep the whole reference in a square JPEG below the provider's 512px limit.
        const side=448,scale=Math.min(side/bitmap.width,side/bitmap.height)
        canvas.width=canvas.height=side
        ctx.fillStyle='white'
        ctx.fillRect(0,0,side,side)
        const w=bitmap.width*scale,h=bitmap.height*scale
        ctx.drawImage(bitmap,(side-w)/2,(side-h)/2,w,h)
        photo=canvas.toDataURL('image/jpeg',0.84).split(',')[1]
        preview.hidden=false
      }finally{bitmap.close()}
      ready()
      options.scrollIntoView({block:'nearest'})
    }catch{file.value='';status.textContent='Choose a readable JPEG, PNG or WebP image up to 5 MB.'}
    finally{file.disabled=skip.disabled=false}
  }
  const count=el('[data-count] input')
  const showImage=(result,response,index)=>{
        const img=document.createElement('img'),a=document.createElement('a')
        img.alt='Generated product image'
        img.src='data:image/jpeg;base64,'+response.image
        a.href=img.src
        a.download='comvayu-product-'+index+'.jpg'
        a.textContent='Download image'
        a.style.display='block'
        result.append(img,a)
        const save=document.createElement('button')
        save.type='button'
        save.textContent='Upload to private storage'
        save.onclick=async()=>{
          save.disabled=true
          try{
            await this.queue
            const bytes=Uint8Array.from(atob(response.image),c=>c.charCodeAt(0))
            const saved=await this.request('/api/images',{method:'POST',headers:{'If-Match':this.revision},body:new Blob([bytes],{type:'image/jpeg'})})
            const link=document.createElement('input')
            link.value=location.origin+saved.url
            link.readOnly=true
            link.setAttribute('aria-label','Private image link')
            result.append(link)
            link.select()
            save.textContent='Saved · copy the link for your draft'
          }catch(err){status.textContent=err.message;save.disabled=false}
        }
        result.append(save)
  }
  const lock=busy=>{
    loading=file.disabled=skip.disabled=send.disabled=query.disabled=count.disabled=busy
    task.disabled=busy||!photo
  }
  let offer,version=0
  const summary=el('[data-direct]')
  function directPrice(){
    if(task.value!=='direct'||!offer)return
    const n=count.valueAsNumber,q=offer.imageQuote,left=offer.remainingImages
    const unavailable=offer.image===false||q===false||offer.analysis===false||offer.textQuote===false
    send.disabled=loading||unavailable||!count.checkValidity()||n>left
    send.textContent='Generate images'
    const analysis=offer.textQuote?.paise??0,images=q?.paise??0
    summary.textContent=unavailable?'Photo analysis and image creation must both be enabled.':left+' images remaining today · 1 photo analysis + '+(Number.isInteger(n)?n:0)+' images'+(analysis?' · ₹'+(analysis/100).toFixed(2)+' analysis':'')+(images?' · ₹'+(images/100).toFixed(2)+' per image':'')+(analysis||images?' · ₹'+((analysis+images*(count.checkValidity()?n:0))/100).toFixed(2)+' if all succeed':'')+(n>left?' · Reduce the count to continue.':'')
  }
  const loadDirect=async()=>{
    const key=++version
    offer=null
    send.disabled=true
    send.textContent='Generate images'
    summary.textContent='Checking allowance…'
    try{
      const data=await this.request('/api/ai')
      if(key!==version||task.value!=='direct')return
      offer=data
      directPrice()
    }catch(err){if(key===version)summary.textContent=err.message}
  }
  count.addEventListener('input',directPrice)
  const directBatch=async()=>{
    if(!photo||!offer||send.disabled)return
    const n=count.valueAsNumber,reference=photo,prior=offer.imageQuote,priorText=offer.textQuote
    lock(true)
    status.classList.add('working')
    status.textContent='Checking availability…'
    status.scrollIntoView({block:'nearest'})

    let done=0
    try{
      await this.queue
      if(this.failed)throw Error('Resolve unsaved changes first.')
      offer=await this.request('/api/ai')
      const quote=offer.imageQuote
      if(!offer.analysis||offer.textQuote?.provider!==priorText?.provider||offer.textQuote?.paise!==priorText?.paise||!offer.image||quote===false||n>offer.remainingImages||quote?.provider!==prior?.provider||quote?.paise!==prior?.paise)throw Error('Availability or pricing changed. Check the updated details.')
      if(!form.isConnected||!modal.open)return
      status.textContent='Analyzing your product and preparing shots…'
      send.textContent='Analyzing product…'
      const {shots}=await this.request('/api/ai',{method:'POST',headers:{'Content-Type':'application/json','If-Match':this.revision},body:JSON.stringify({
        task:'prepareImages',photo:reference,count:n,imageRate:quote?.paise??0,confirmed:true,...offer.textQuote
      })})
      const rejected=[]
      if(shots?.length!==n)throw Error('Could not prepare your images.')
      for(let i=0;i<n;i++){
        if(!form.isConnected||!modal.open)return
        status.textContent=send.textContent='Generating '+(i+1)+' of '+n+'…'
        let response
        try{
          response=await this.request('/api/ai',{method:'POST',headers:{'Content-Type':'application/json','If-Match':this.revision},body:JSON.stringify({
            task:'image',photo:reference,shot:shots[i],confirmed:true,...quote
          })})
        }catch(err){
          if(err.status!==422)throw err
          rejected.push({index:i+1,message:err.message})
          continue
        }
        if(!response.image)throw Error('No image returned.')
        const card=document.createElement('article')
        result.append(card)
        showImage(card,response,result.children.length)
        done++
        offer.remainingImages--
      }
      status.textContent=rejected.length?done+' of '+n+' ready. Image(s) '+rejected.map(r=>r.index).join(', ')+' declined. '+rejected[0].message+' Try a different product photo or review instructions under Write a photo prompt.':done+' images ready. Download or save your favorites.'
    }catch(err){status.textContent=done+' of '+n+' ready. '+err.message}
    finally{status.classList.remove('working');lock(false);directPrice();status.scrollIntoView({block:'nearest'})}
  }
  const renderChoices=(base,n)=>{
    const styles=['Front view, seamless white background','Three-quarter angle with soft shadows','Close-up of visible product details','Minimal lifestyle setting with natural light','Overhead flat lay on a neutral surface','Premium studio shot with dramatic side lighting']
    const variants=base.split(/\s*\|\|\s*|\n+(?=\s*(?:\d+[.)]|Prompt \d+:))/i).map(v=>v.trim()).filter(Boolean)
    result.replaceChildren()
    const cards=[]
    for(let i=0;i<n;i++){
      const card=document.createElement('article')
      card.style='padding:12px;border:1px solid #dedfee;border-radius:12px;margin:10px 0'
      card.innerHTML='<label><input type="checkbox" checked> Image '+(i+1)+' · '+styles[i]+'</label><textarea rows="4" maxlength="2048" aria-label="Prompt '+(i+1)+'"></textarea><div></div>'
      const field=card.querySelector('textarea'),pick=card.querySelector('input'),out=card.querySelector('div')
      field.value=((variants[i]||variants[0]||query.value).trim().replace(/\s+/g,' ').slice(0,1900)+'\n'+styles[i]+'. Preserve the exact product, colors and markings.')
      cards.push({pick,field,out,index:i+1})
      result.append(card)
    }
    const create=document.createElement('button')
    create.type='button'
    create.className='primary'
    create.textContent='Generate selected images'
    const price=document.createElement('p')
    const feedback=document.createElement('div')
    feedback.setAttribute('role','status')
    feedback.style='margin:8px 0;overflow-wrap:anywhere'
    result.append(price,feedback,create)
    const report=message=>{status.textContent=feedback.textContent=message}
    let previewSettings
    const updatePrice=()=>{
      const n=cards.filter(c=>c.pick.checked&&!c.done).length
      const quote=previewSettings?.imageQuote
      price.textContent=!previewSettings?'Checking availability…':previewSettings.image===false||quote===false?'Image creation is unavailable.':n+' selected · '+(quote?.provider||'Cloudflare')+(quote?.paise&&n?' · ₹'+(quote.paise*n/100).toFixed(2)+' if all succeed':'')
      const remaining=previewSettings?.remainingImages
      if(Number.isInteger(remaining)){
        price.textContent+=' · '+remaining+' remaining today'
        if(remaining===0&&previewSettings.image!==false){
          const reset=previewSettings.imageResetAt
          price.textContent+=reset?' · Resets '+new Date(reset).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):''
          if(n)feedback.textContent='Daily image limit reached. Try again after the daily reset.'
        }else if(remaining>0&&n>remaining)feedback.textContent='Select up to '+remaining+' images by unchecking extra prompts.'
        else if(!loading&&feedback.textContent.startsWith('Select up to'))feedback.textContent=''
      }
      create.disabled=!previewSettings||previewSettings.image===false||quote===false||!n||n>remaining||remaining===0
      create.textContent='Generate selected images'
    }
    for(const c of cards)c.pick.onchange=updatePrice
    updatePrice()
    this.request('/api/ai').then(data=>{
      previewSettings=data
      if(data.remainingImages>0&&data.remainingImages<cards.length){
        cards.forEach((c,i)=>{c.pick.checked=i<data.remainingImages})
        feedback.textContent='Selected the first '+data.remainingImages+' shots to fit your remaining allowance. You can change the selection.'
      }
      updatePrice()
    }).catch(err=>{price.textContent=err.message})
    status.textContent='Edit your prompts and select the images to create.'
    create.onclick=async()=>{
      let activeCard
      const selected=cards.filter(c=>c.pick.checked&&!c.done)
      if(!selected.length||selected.some(c=>!c.field.value.trim())){report('Select at least one image and complete each prompt.');return}
      lock(true)
      report('Checking image allowance…')
      create.textContent='Preparing images…'
      create.disabled=true
      for(const c of cards)c.pick.disabled=c.field.disabled=true
      try{
        await this.queue
        if(this.failed)throw Error('Resolve unsaved changes first.')
        const settings=await this.request('/api/ai'),quote=settings.imageQuote
        const previous=previewSettings.imageQuote
        previewSettings=settings
        if(settings.image===false||quote===false)throw Error('Image creation is unavailable for this account.')
        if(selected.length>settings.remainingImages)throw Error('Select fewer images. Remaining today: '+settings.remainingImages)
        if(previous?.provider!==quote?.provider||previous?.paise!==quote?.paise||!form.isConnected||!modal.open)throw Error('Settings changed. Review the updated price and try again.')
        const failed=[]
        for(const [i,c] of selected.entries()){
          if(!form.isConnected||!modal.open)return
          activeCard=c
          c.out.textContent='Generating image '+c.index+'…'
          c.out.scrollIntoView({block:'nearest'})
          create.textContent='Generating '+(i+1)+' of '+selected.length+'…'
          report(create.textContent)
          let response
          try{
            response=await this.request('/api/ai',{method:'POST',headers:{'Content-Type':'application/json','If-Match':this.revision},body:JSON.stringify({task:'image',input:c.field.value.trim().replace(/\s+/g,' '),photo:photo||undefined,confirmed:true,...quote})})
          }catch(err){
            if(err.status!==422)throw err
            c.out.textContent=err.message
            failed.push(c)
            activeCard=null
            continue
          }
          if(!response.image)throw Error('Image unavailable. Review your selection before retrying.')
          c.out.replaceChildren()
          showImage(c.out,response,c.index)
          activeCard=null
          c.pick.checked=false
          c.done=true
          if(Number.isInteger(settings.remainingImages))settings.remainingImages--
        }
        if(failed.length){
          report((selected.length-failed.length)+' of '+selected.length+' ready. Review prompt '+failed.map(c=>c.index).join(', ')+'. Only unfinished shots remain selected. '+failed[0].out.textContent)
        }else report('Images ready. Download or save your favorites.')
      }catch(e){
        report(e.message||'Image request interrupted. Please retry.')
        if(activeCard)activeCard.out.textContent=e.message+' Completed images are preserved. Select this shot to retry.'
      }
      finally{
        lock(false)
        for(const c of cards)c.pick.disabled=c.field.disabled=!!c.done
        updatePrice()
        feedback.scrollIntoView({block:'nearest'})
      }
    }
    result.scrollIntoView({block:'nearest'})
  }
  form.onsubmit=async e=>{
    e.preventDefault()
    if(loading)return
    if(task.value==='direct')return directBatch()
    if(!task.value||!query.value.trim())return
    const image=task.value==='image'
    const n=count.valueAsNumber
    if(image)return renderChoices(query.value,n)
    let settings
    try{settings=await this.request('/api/ai')}catch(e){status.textContent=e.message;return}
    if(settings.analysis===false){status.textContent='Photo analysis is unavailable. Choose Generate a product image for manual prompts.';return}
    const quote=settings.textQuote
    if(!consentAI(quote,false,settings.globalAI))return
    loading=file.disabled=skip.disabled=send.disabled=task.disabled=query.disabled=true
    status.textContent='Working on your request…'
    result.replaceChildren()
    try{
      await this.queue
      if(this.failed)throw Error('Resolve unsaved changes and reload first.')
      const response=await this.request('/api/ai',{method:'POST',headers:{'Content-Type':'application/json','If-Match':this.revision},body:JSON.stringify({
        task:task.value,input:query.value.trim()+(task.value==='photo'?' Analyze the visible product. Write '+n+' distinct photo prompts of at most 40 words each for this same product. Separate prompts with || and no numbering.':''),photo:photo?(image?photo:original):undefined,confirmed:true,...quote
      })})
      if(!form.isConnected||!modal.open)return
      status.textContent='Review the result before using it.'
      if(task.value==='photo'){
        renderChoices(response.answer,n)

      }else{
        const output=document.createElement('textarea'),copy=document.createElement('button')
        output.className='reply'
        output.setAttribute('aria-label','Editable AI response')
        output.value=response.answer
        output.style.width='100%'
        copy.type='button'
        copy.textContent='Copy response'
        copy.onclick=async()=>{try{await navigator.clipboard.writeText(output.value);copy.textContent='Copied'}catch{output.select()}}
        result.append(output,copy)
      }
      result.scrollIntoView({block:'nearest'})
    }catch(err){
      if(task.value==='photo'&&[502,504].includes(err.status)&&form.isConnected&&modal.open){
        renderChoices('Use the supplied product photo as the exact reference. '+(query.value===examples.photo?'':query.value),n)
        status.textContent='Photo analysis failed. These are editable studio templates. '+err.message
      }else status.textContent=err.message
      status.scrollIntoView({block:'nearest'})
    }
    finally{loading=file.disabled=skip.disabled=send.disabled=query.disabled=false;task.disabled=!photo}
  }
}

cloud.switcher=function(){
  const b=this.business
  if(window.portalId)return '<b style="max-width:32vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+E(this.theme?.name||b.name)+'</b>'
  return '<button aria-label="Switch business" onclick="cloud.teams()" style="max-width:clamp(95px,18vw,240px);overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#5836ca;background:#f1eeff">'+E(b.name)+' · '+b.role+'<span id="invitationCount"></span> ▾</button>'
}
cloud.switch=async function(id){
  await this.queue
  if(this.failed)return this.recover()
  history.replaceState(null,'',id?'/#business-'+id:'/')
  location.reload()
}
cloud.teams=async function(){
  await this.queue
  if(this.failed)return this.recover()
  try{
    const {businesses,members}=await this.request('/api/businesses')
    this.invitations=businesses.filter(b=>!b.accepted).length
    this.update()
    const active=businesses.find(b=>this.selection?b.id===this.selection:b.home)
    const roles=role=>['Viewer','Editor'].map(r=>'<option '+(r===role?'selected':'')+'>'+r+'</option>').join('')
    const action=(label,act,id,index='')=>'<button type="button" data-act="'+act+'" data-id="'+id+'" data-index="'+index+'">'+label+'</button>'
    const row='<div class="row wrap" style="padding:12px 0;border-bottom:1px solid #e6e6ef;gap:10px">'
    const list=businesses.map(b=>row+'<div style="overflow-wrap:anywhere"><b>'+E(b.name)+'</b><br><small>'+E(b.owner)+' · '+b.role+'</small></div><div class="flex wrap">'+
      (!b.accepted?action('Accept','accept',b.id)+action('Decline','decline',b.id):
        (b===active?'<span class="pill">Current</span>':action('Switch','switch',b.id))+(b.role!=='Owner'?action('Leave','leave',b.id):''))+'</div></div>').join('')
    const team=active?.role==='Owner'?'<h3>Team · '+E(active.name)+'</h3><p>Invite an existing COMVAYU user. They can accept in Businesses and team. Viewers can read and export all business records. Editors can also change records, manage images and use AI.</p>'+
      '<form id="inviteMember" class="flex wrap"><label>Employee username<input name="name" required maxlength="48" autocomplete="off"></label><label>Team role<select name="role">'+roles()+'</select></label><button class="primary">Invite</button></form>'+
      members.map((m,i)=>m.business!==active.id?'':row+'<div><b>'+E(m.name)+'</b><br><small>'+(m.accepted?'Member':'Invitation pending')+'</small></div><div class="flex wrap"><select aria-label="Role for '+E(m.name)+'" data-member="'+i+'">'+roles(m.role)+'</select>'+action('Save role','role',active.id,i)+action(m.accepted?'Remove':'Cancel invite','remove',active.id,i)+'</div></div>').join(''):''
    show('Businesses and team','<div id="businessPanel">'+list+
      '<form id="newBusiness" class="flex wrap"><label>Business name<input required maxlength="60" name="name" placeholder="New business"></label><button class="primary">Create business</button></form><hr>'+team+'<p role="alert" style="color:#ad2445"></p></div>')
    const panel=document.getElementById('businessPanel')
    let busy=false
    const submit=async data=>{
      if(busy)return
      busy=true
      try{
        const result=await this.request('/api/businesses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
        if(data.action==='create')return this.switch(result.id)
        if(data.action==='leave'&&active?.id===data.business)return this.switch('')
        if(panel.isConnected&&modal.open)await this.teams()
      }catch(e){panel.querySelector('[role=alert]').textContent=e.message}
      finally{busy=false}
    }
    panel.onsubmit=e=>{
      e.preventDefault()
      submit({...Object.fromEntries(new FormData(e.target)),business:active?.id,action:e.target.id==='newBusiness'?'create':'invite'})
    }
    panel.onclick=e=>{
      const {act,id,index}=e.target.dataset
      if(!act||busy)return
      if(act==='switch')return this.switch(businesses.find(b=>b.id===id).home?'':id)
      if(['remove','leave','decline'].includes(act)&&!confirm('Confirm '+act+'?'))return
      submit({action:act,business:id,name:members[index]?.name,role:panel.querySelector('[data-member="'+index+'"]')?.value})
    }
  }catch(e){alert(e.message)}
}

cloud.billing=async function(cycle='monthly'){
  try{
    const data=await this.request('/api/billing')
    const {subscription:s,plan,used,limits,plans,prices}=data
    const date=value=>value?new Date(value).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}):'—'
    const money=n=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(n/100)
    const row='<div class="row wrap" style="gap:8px;padding:12px 0;border-bottom:1px solid #e4e6ef">'
    const labels={text:'AI text / hour',images:'AI images / day',storage:'Storage · MB',businesses:'Businesses',seats:'Employee seats'}
    const metrics=Object.keys(labels).map(k=>'<div style="padding:6px 0">'+labels[k]+' · <b>'+Number(used[k].toFixed(2))+' / '+limits[k]+'</b><progress style="display:block;width:100%;accent-color:#6146db" max="'+(limits[k]||1)+'" value="'+used[k]+'"></progress></div>').join('')
    const offers=Object.entries(plans).map(([name,p])=>{
      const amount=data.offers[name+cycle]??prices[name+cycle]
      const discount=data.discounts[name]
      const quote=Math.round(amount*(100-(discount?.percent||0))/100)
      const buttons=s?.managed?'':(name==='Free'&&plan!=='Free'?'<button data-change="downgrade" data-tier="Free">Switch to Free now</button>':'')+
        (p.trialDays&&!data.trialUsed&&plan==='Free'?'<button data-change="startTrial" data-tier="'+name+'">Try '+p.trialDays+' days</button>':'')+
        (name!=='Free'&&data.offers[name+cycle]?'<button data-change="request" data-tier="'+name+'" data-amount="'+quote+'">Request '+(name===plan?'renewal':'plan')+' · '+money(quote)+(discount?' ('+discount.percent+'% off)':'')+'</button>':'')
      return row+'<div><b>'+name+'</b> · '+(name==='Free'?'₹0':amount?money(amount)+' '+cycle:'Contact administrator')+
        '<p>'+p.businesses+' businesses · '+p.seats+' seats · '+p.storage+' MB<br>'+p.text+' AI text/hour · '+p.images+' images/day</p></div>'+
        (p.disabled?.length?'<small>Excluded · '+p.disabled.join(', ')+'</small>':'')+buttons+
        (name===plan?'<span class="pill">Current</span>':prices[name+cycle]&&!s?.managed&&plan==='Free'?'<button class="primary" data-plan="'+name+'">Subscribe</button>':'')+'</div>'
    }).join('')
    const payments=data.payments.map((p,i)=>row+'<div><b>'+money(p.amount)+' · '+E(p.plan)+'</b><br>'+date(p.paid)+' IST<br><small>'+E(p.payment)+' · '+E(p.invoice||'Paid · receipt available')+'</small></div><button data-receipt="'+i+'">Receipt</button>'+(p.refund?'Refund · '+E(p.refund):'<button data-refund="'+i+'">Request refund</button>')+(p.invoice?'<button data-invoice="'+i+'">View invoice</button>':'')+'</div>').join('')
    show('Billing and usage','<div id="billingPanel"><p>Personal account · '+E(this.name)+' · '+(data.mode==='manual'?'Online checkout unavailable':E(data.mode)+' mode')+'</p>'+
      '<h3>'+plan+' plan</h3>'+(s?'<p>'+E(s.plan)+' · '+E(s.cycle)+' · '+E(s.status)+(s.stopping?' · renewal stopped':'')+'<br>Term ends · '+date(s.expires)+' IST'+(s.renews?'<br>Next charge · '+date(s.renews)+' IST':'')+'</p>':'')+
      (s?.checkout?'<a target="_blank" rel="noopener" href="'+E(s.checkout)+'">Resume checkout</a> ':'')+
      (s?.managed&&!s.stopping?'<button data-cancel>Cancel subscription</button>':'')+
      (data.request?'<p>Latest request · '+E(data.request.plan)+' · '+E(data.request.cycle)+' · '+money(data.request.amount)+' · '+E(data.request.status)+'</p>':'')+
      (['pending','halted'].includes(s?.status)?'<p role="status">Payment failed. Review your payment method with Razorpay.</p>':'')+
      '<p>Requests need manual verification and replace your previous request. Discounts apply only to manual payments. Trials end automatically without a charge.</p>'+
      metrics+'<p>Seats include pending invites per business. Account restrictions may lower AI limits.</p><hr>'+
      '<label>Billing cycle<select id="cycle" aria-label="Billing cycle"><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></label>'+offers+
      (data.customerMode?'<h3>Customer payment link · '+E(data.customerMode)+'</h3><label>Amount in INR<input id="linkAmount" type="number" min="1" step="0.01"></label><button data-link>Create link</button><p id="linkResult" style="overflow-wrap:anywhere"></p>':'')+
      '<h3>AI usage this month · IST</h3><p>'+(plan==='Free'?'Earlier paid usage may appear below.':'Recorded for manual billing. No automatic debit.')+'</p>'+data.usageAI.map(r=>'<p>'+E(r.kind)+' · '+E(r.provider)+' × '+r.count+' · '+money(Number(r.total))+'</p>').join('')+
      '<h3>Invoices and payments</h3>'+(payments||'<p>No payments recorded.</p>')+
      '<h3>Subscription history</h3>'+data.history.map(h=>'<p>'+date(h.created)+' · '+E(h.plan)+' · '+E(h.cycle)+' · '+E(h.status)+'</p>').join('')+
      '<p role="alert"></p><button data-refresh>Refresh billing</button></div>')
    const panel=document.getElementById('billingPanel')
    panel.querySelectorAll('[data-receipt]').forEach(b=>b.onclick=e=>{
      e.stopPropagation()
      const p=data.payments[b.dataset.receipt]
      const url=URL.createObjectURL(new Blob([['COMVAYU · Payment receipt',this.name,p.payment,date(p.paid)+' IST',p.plan+' · '+p.cycle,'Paid '+money(p.amount)].join('\n')],{type:'text/plain;charset=utf-8'}))
      const a=document.createElement('a')
      a.href=url
      a.download='COMVAYU-receipt-'+p.payment+'.txt'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(url),30000)
    })
    const select=panel.querySelector('select')
    select.value=cycle
    select.onchange=()=>this.billing(select.value)
    panel.onclick=async e=>{
      const btn=e.target.closest('button')
      if(!btn)return
      if(btn.hasAttribute('data-refresh'))return this.billing(cycle)
      const {plan:name,invoice}=btn.dataset
      if(name&&!confirm('Continue to Razorpay for '+money(prices[name+cycle])+' '+cycle+' recurring for up to 10 years unless cancelled?'))return
      if(btn.hasAttribute('data-cancel')&&!confirm('Stop renewal or cancel the pending checkout? Paid access continues through its term.'))return
      btn.disabled=true
      try{
        if(btn.hasAttribute('data-link')){
          const input=panel.querySelector('#linkAmount')
          if(!input.value||!input.checkValidity())throw Error('Enter a valid amount.')
          const amount=Math.round(input.valueAsNumber*100)
          if(confirm('Create a customer payment link for '+money(amount)+' in '+data.customerMode+' mode?')){
            const result=await this.request('/api/billing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'link',amount})})
            panel.querySelector('#linkResult').textContent=result.url
          }
          btn.disabled=false
          return
        }
        const {change,tier,refund}=btn.dataset
        if(change||refund!==undefined){
          const question=change==='downgrade'?'End your current term immediately without a refund?':change==='startTrial'?'Start your one-time trial on '+tier+'?':change==='request'?'Request '+tier+' · '+cycle+' for '+money(btn.dataset.amount)+'? No payment will be taken.':'Request a full refund for '+data.payments[refund].payment+'?'
          if(!confirm(question)){btn.disabled=false;return}
          const body=change?{action:change,plan:tier,cycle,amount:Number(btn.dataset.amount)}:{action:'refund',payment:data.payments[refund].payment}
          await this.request('/api/billing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
          return this.billing(cycle)
        }
        const payload=name?{action:'subscribe',plan:name,cycle,amount:prices[name+cycle]}:invoice!==undefined?{action:'invoice',payment:data.payments[invoice].payment}:{action:'cancel'}
        const result=await this.request('/api/billing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
        if(result.url)location.assign(result.url)
        else await this.billing(cycle)
      }catch(err){panel.querySelector('[role=alert]').textContent=err.message;btn.disabled=false}
    }
  }catch(err){alert(err.message)}
}

cloud.unread=0
cloud.bell=function(){
  if(window.portalId)return ''
  return '<button aria-label="Notifications" title="Notifications" onclick="cloud.inbox()" style="position:relative;padding:8px;flex-shrink:0"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 21h4"/></svg><span id="unreadCount" aria-live="polite" style="position:absolute;right:-6px;top:-6px;font-size:11px;background:#6043db;color:white;border-radius:16px;line-height:18px;min-width:18px" '+(this.unread?'':'hidden')+'>'+this.unread+'</span></button>'
}
cloud.count=function(n){
  this.unread=n
  const badge=document.getElementById('unreadCount')
  if(badge){badge.hidden=!n;badge.textContent=n}
}
cloud.refreshCount=async function(){
  if(window.portalId)return
  if(!this.name||document.hidden)return
  try{this.count((await this.request('/api/notifications/count')).unread)}catch{}
}
setInterval(()=>cloud.refreshCount(),30000)
document.addEventListener('visibilitychange',()=>cloud.refreshCount())
cloud.inbox=async function(cursor='',mode='history',notice=''){
  try{
    const data=await this.request('/api/notifications'+(cursor?'?before='+cursor:''))
    this.count(data.unread)
    const action=(label,key)=>'<button type="button" data-action="'+key+'">'+label+'</button>'
    const prefs=data.preferences
    const history=data.items.map(n=>'<div style="border-bottom:1px solid #dedeea;padding:14px;border-radius:10px;overflow-wrap:anywhere;background:'+(n.seen?'transparent':'#f2f0ff')+'">'+
      '<div class="row wrap"><b>'+E(n.title)+'</b><small>'+new Date(n.created).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST</small></div>'+
      '<p style="white-space:pre-wrap">'+E(n.message)+'</p><div class="row wrap"><small>'+E(n.category)+'</small>'+action(n.seen?'Mark unread':'Mark read',n.id)+'</div></div>').join('')
    const settings=(data.enabled?'':'<p>Email delivery is not configured. In-app alerts are active.</p>')+
      (prefs?'<p>Verified · '+E(prefs.email)+'</p><form data-type="preferences">'+data.categories.map(c=>'<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="topics" value="'+c+'" style="width:auto" '+(prefs.topics.includes(c)?'checked':'')+'>'+c+'</label>').join('')+'<button class="primary">Save preferences</button></form>'+action('Remove address','disconnect'):
      data.enabled?'<form data-type="code"><label>Email address<input name="email" type="email" required maxlength="254"></label><button>Send verification code</button></form><form data-type="verify"><label>Verification code<input name="code" autocomplete="one-time-code" inputmode="numeric" required pattern="[0-9]{6}"></label><button class="primary">Verify email</button></form>':'')
    show('Notifications','<div id="inbox"><div class="row wrap">'+action('History · '+data.unread+' unread','history')+action('Email preferences','email')+'</div><p role="status">'+E(notice)+'</p>'+
      (mode==='email'?settings:(data.unread?action('Mark all read','all'):'')+(history||'<p>No notifications yet.</p>')+(data.more?action('Older notifications','older'):'')+(cursor?action('Latest','history'):''))+'</div>')
    const box=document.getElementById('inbox')
    const post=async payload=>{
      if(box.inert)return
      box.inert=true
      try{
        await this.request('/api/notifications',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
        if(box.isConnected&&modal.open)await this.inbox(cursor,mode,({code:'Code sent. It expires in 10 minutes.',verify:'Verified. Choose your email categories.',preferences:'Preferences saved.',disconnect:'Address removed.'})[payload.action])
      }catch(e){box.querySelector('[role=status]').textContent=e.message}
      finally{box.inert=false}
    }
    box.onclick=e=>{
      const key=e.target.dataset.action
      if(!key)return
      if(key==='history'||key==='email')return this.inbox('',key)
      if(key==='older')return this.inbox(data.items.at(-1).id)
      const item=data.items.find(n=>n.id===key)
      return post(item?{action:'seen',target:item.id,seen:!item.seen}:{action:key})
    }
    box.onsubmit=e=>{
      e.preventDefault()
      const f=new FormData(e.target)
      post({action:e.target.dataset.type,...Object.fromEntries(f),topics:f.getAll('topics')})
    }
  }catch(e){alert(e.message)}
}

cloud.integrations=async function(){
  await this.queue
  if(this.failed)return this.recover()
  try{
    const {business,keys,scopes}=await this.request('/api/integrations')
    const labels=['Read products','Read stock balances','Read order lines','Import new order lines']
    const when=s=>s?new Date(s).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST':'Never'
    const listed=keys.map((key,i)=>'<div style="border-bottom:1px solid #e6e7ef;padding:12px 0;overflow-wrap:anywhere"><div class="row wrap"><b>'+E(key.label)+' · …'+E(key.suffix)+'</b><button data-revoke="'+i+'">Revoke</button></div><small>'+E(key.scopes.join(', '))+'<br>Expires '+when(key.expires)+'<br>Last used · '+when(key.last_used)+'</small></div>').join('')
    show('API and integrations','<div id="apiPanel"><p>Business · <b>'+E(business)+'</b></p><p>Each key grants access to this business only. Use a separate key for each integration.</p>'+
      '<details class="note"><summary>Connect Google Sheets, Make or Zapier</summary><p>For Google Sheets, create a read-only key. Paste the <a href="/api/v1/sheets.gs" download>Sheets connector</a> into Extensions → Apps Script in a private spreadsheet. Save and reload. Use the COMVAYU menu to connect and refresh data.</p>'+
      '<p>For an HTTP integration, use GET with products, inventory or orders under <code>'+E(location.origin)+'/api/v1/</code>. Set the Authorization header to Bearer followed by a space and your key. Use the integration’s secret store.</p>'+
      '<a href="/api/v1/openapi.json" target="_blank" rel="noopener">Open API specification</a></details>'+
      '<h3>Active keys · '+keys.length+' / 10</h3>'+(listed||'<p>No active keys.</p>')+
      '<form id="createKey"><label>Key name<input name="label" placeholder="Example · Stock spreadsheet" required maxlength="60" autocomplete="off"></label>'+
      '<label>Expires after<select name="days"><option value="7">7 days</option><option selected value="30">30 days</option><option value="90">90 days</option></select></label>'+
      scopes.map((s,i)=>'<label class="flex"><input type="checkbox" name="permissions" style="width:auto" value="'+s+'">'+labels[i]+'</label>').join('')+
      '<button class="primary">Create API key</button></form><p role="alert"></p></div>')
    const box=document.getElementById('apiPanel')
    const run=async payload=>{
      if(box.inert)return
      box.inert=true
      try{
        const result=await this.request('/api/integrations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
        if(!box.isConnected||!modal.open)return
        if(!result.secret)return this.integrations()
        box.innerHTML='<p>Save this key now. It will only be shown once. Anyone with the key can use the selected permissions.</p><label>New API key<textarea readonly autocomplete="off"></textarea></label><div class="row"><button id="copySecret">Copy key</button><button class="primary" id="keyDone">Done</button></div>'
        const field=box.querySelector('textarea')
        field.value=result.secret
        modal.addEventListener('close',()=>{field.value=''},{once:true})
        document.getElementById('copySecret').onclick=async event=>{
          const button=event.currentTarget
          try{await navigator.clipboard.writeText(field.value);button.textContent='Copied'}catch{field.select();button.textContent='Copy manually'}
        }
        document.getElementById('keyDone').onclick=()=>{field.value='';this.integrations()}
      }catch(err){box.querySelector('[role=alert]').textContent=err.message}
      finally{box.inert=false}
    }
    box.onclick=e=>{
      const key=keys[e.target.dataset.revoke]
      if(key&&confirm('Revoke '+key.label+' immediately?'))run({action:'revoke',id:key.id})
    }
    box.onsubmit=e=>{
      e.preventDefault()
      const form=new FormData(e.target)
      const permissions=form.getAll('permissions')
      if(permissions.includes('orders:import')&&!confirm('Allow this integration to add orders to '+business+'?'))return
      run({action:'create',label:form.get('label'),days:Number(form.get('days')),permissions})
    }
  }catch(e){alert(e.message)}
}

cloud.applyTheme=function(theme){
  this.theme=theme
  document.body.classList.toggle('branded',!!theme)
  document.body.style.setProperty('--v',theme?.color||'#6544e9')
  document.title=(theme?.name||'COMVAYU')+' | Listing workspace'
  document.querySelector('meta[name="theme-color"]').content=theme?.color||'#6544e9'
  document.querySelector('link[rel=icon]').href=theme?.logo||'/icon-192.png'
}
cloud.brandAction=function(data){
  return this.request('/api/branding',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
}
cloud.portalCode=async function(){
  try{
    const result=await this.brandAction({action:'code'})
    show('Workspace access','<p>Open <a target="_blank" rel="noopener" href="https://'+E(result.hostname)+'/">'+E(result.hostname)+'</a> and paste this single-use code within two minutes. Keep it private.</p><label>Portal code<input readonly autocomplete="off"></label>')
    const field=modal.querySelector('input')
    field.value=result.code
    field.select()
    const timeout=setTimeout(()=>{field.value=''},120000)
    modal.addEventListener('close',()=>{clearTimeout(timeout);field.value=''},{once:true})
  }catch(e){alert(e.message)}
}
cloud.branding=async function(){
  try{
    const b=await this.request('/api/branding')
    const t=b.branding||{name:this.business.name,color:'#6544e9',tagline:'',logo:''}
    let logo=t.logo
    const state=b.active?'Active':b.approved?'DNS check overdue':b.verified?'Verified · awaiting approval':'Waiting for DNS'
    show('Branding and domain','<form id="brandEditor">'+
      '<div class="note" style="overflow-wrap:anywhere"><div class="flex"><img width="44" height="44" alt="" style="object-fit:contain"><strong></strong></div><p></p></div>'+
      '<label>Display name<input name="displayName" maxlength="36" required value="'+E(t.name.slice(0,36))+'"></label>'+
      '<label>Sign-in tagline<input name="tagline" maxlength="120" value="'+E(t.tagline)+'"></label>'+
      '<label>Accent color<input type="color" name="color" style="height:44px;padding:4px" value="'+E(t.color)+'"></label>'+
      '<label>Logo · PNG or JPEG up to 2 MB<input type="file" name="logo" accept="image/png,image/jpeg"></label>'+
      '<button type="button" id="clearLogo">Remove logo</button><p role="alert"></p>'+
      '<div class="row wrap"><button type="button" id="resetBrand">Restore defaults</button><button class="primary">Save branding</button></div></form>'+
      '<hr><h3>Custom domain</h3><form id="domainEditor">'+(b.hostname?'<p><b>'+E(b.hostname)+'</b> · '+state+'</p>'+
      '<p>Add and keep this TXT record. Ask Super Admin to attach the hostname to Railway and approve it after HTTPS is ready.</p>'+
      '<label>TXT name<input readonly value="_comvayu.'+E(b.hostname)+'"></label><label>TXT value<input readonly value="comvayu-verification='+E(b.challenge)+'"></label>'+
      '<div class="row wrap"><button type="button" id="removeDomain">Remove domain</button><button>Verify DNS</button></div>':
      '<label>Hostname<input required name="hostname" maxlength="240" placeholder="shop.example.com"></label><button>Request domain</button>')+'<p role="alert"></p></form>')
    const form=document.getElementById('brandEditor'),domain=document.getElementById('domainEditor')
    if(!b.domainsEnabled){
      domain.innerHTML='<p>Custom domains are paused by the platform. Your branding stays active.</p>'+(b.hostname?'<p>'+E(b.hostname)+'</p><button type="button" id="removeDomain">Remove domain</button>':'')+'<p role="alert"></p>'
    }
    const preview=()=>{
      const box=form.querySelector('.note'),f=form.elements
      box.querySelector('strong').textContent=f.displayName.value
      box.querySelector('strong').style.color=f.color.value
      box.style.borderLeft='5px solid '+f.color.value
      box.querySelector('p').textContent=f.tagline.value
      const image=box.querySelector('img')
      image.hidden=!logo
      if(logo)image.src=logo
    }
    preview()
    form.oninput=preview
    document.getElementById('clearLogo').onclick=()=>{form.elements.logo.value='';logo='';preview()}
    form.elements.logo.onchange=async e=>{
      const file=e.target.files[0]
      if(!file)return
      const status=form.querySelector('[role=alert]')
      form.inert=true
      try{
        if(file.size>2097152||!['image/png','image/jpeg'].includes(file.type))throw Error()
        const image=await createImageBitmap(file)
        const canvas=document.createElement('canvas')
        canvas.width=canvas.height=192
        const scale=192/Math.max(image.width,image.height),w=image.width*scale,h=image.height*scale
        canvas.getContext('2d').drawImage(image,(192-w)/2,(192-h)/2,w,h)
        image.close()
        logo=canvas.toDataURL('image/png')
        status.textContent=''
        preview()
      }catch{status.textContent='Choose a valid PNG or JPEG up to 2 MB.'}
      finally{form.inert=false}
    }
    const submit=async (box,payload)=>{
      if(box.inert)return
      box.inert=true
      try{
        const updated=await this.brandAction(payload)
        this.domain=updated.active?updated.hostname:null
        this.applyTheme(updated.branding)
        render()
        if(box===domain&&box.isConnected&&modal.open)await this.branding()
        else if(box.isConnected)modal.close()
      }catch(e){box.querySelector('[role=alert]').textContent=e.message}
      finally{box.inert=false}
    }
    form.onsubmit=e=>{
      e.preventDefault()
      const f=form.elements
      submit(form,{action:'save',theme:{name:f.displayName.value,tagline:f.tagline.value,color:f.color.value,logo}})
    }
    document.getElementById('resetBrand').onclick=()=>{if(confirm('Restore default branding? Your domain will remain linked.'))submit(form,{action:'reset'})}
    domain.onsubmit=e=>{e.preventDefault();submit(domain,b.hostname?{action:'verify'}:{action:'domain',hostname:domain.elements.hostname.value})}
    if(b.hostname)document.getElementById('removeDomain').onclick=()=>{if(confirm('Disconnect this domain and end portal access?'))submit(domain,{action:'remove'})}
  }catch(e){alert(e.message)}
}
