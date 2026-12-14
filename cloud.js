const cloud={
  pending:0, failed:false, queue:Promise.resolve(), status:'Saved',
  async request(url,options={}){
    const response=await fetch(url,{...options,headers:{'X-Comvayu':'1',...options.headers}})
    const data=await response.json()
    if(!response.ok)throw Error(data.error)
    return data
  },
  async start(){
    const state=await this.request('/api/workspace')
    this.name=state.name
    this.revision=state.revision
    return state.data||{1:[],2:[],3:[],4:[],6:[],7:[],history:[]}
  },
  update(){
    const label=document.querySelector('#sync')
    if(label)label.textContent=this.failed?'Unsaved':this.pending?'Saving…':'Saved'
  },
  save(data){
    const frozen=JSON.stringify(data)
    this.pending++
    this.update()
    this.queue=this.queue.then(async()=>{
      if(this.failed)return
      const result=await this.request('/api/workspace',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{"revision":"'+this.revision+'","data":'+frozen+'}'})
      this.revision=result.revision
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
    show('Workspace settings','<p>Signed in as <b>'+E(this.name)+'</b>. Images are private and stored separately from exported records.</p><br>'+button('Export records as JSON',"download('COMVAYU.json',JSON.stringify(d))")+'<br>'+button('Import records from this browser','cloud.importLocal()')+'<p>Import is available in an empty workspace. It leaves the original browser copy intact.</p><br>'+button('Manage uploaded images','cloud.images()')+'<br>'+button('Sign out','cloud.logout()'))
  },
  importLocal(){
    if([1,2,3,4,6,7].some(n=>d[n].length))return alert('This workspace already contains records.')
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
      show('Private images','<p>'+(used/1048576).toFixed(2)+' of 50 MB used. Select an image to view or save a copy.</p>'+files.map((f,i)=>{
        const url='/api/images/'+f.id
        return '<div class="row" style="margin-top:12px"><a target="_blank" rel="noopener" href="'+url+'"><img loading="lazy" style="width:74px;height:66px;object-fit:cover" alt="Image '+(i+1)+'" src="'+url+'"></a><small>'+Math.ceil(f.bytes/1024)+' KB</small>'+(records.includes(f.id)?'In use':button('Delete unused','cloud.removeImage('+i+')'))+'</div>'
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
      form.querySelector('img').src=result.url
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
    {listing:'Write title and description',keywords:'Suggest keywords',quality:'Review listing quality',competitor:'Compare competitors',growth:'Plan a sales experiment'}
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
    input.value=(image&&r.Prompt?r.Prompt:info).trim().slice(0,2600)
    note.textContent=image?(settings.image?'Cloudflare Workers AI · FLUX.1 Schnell · Usage charges may apply. Only the text below is sent. Review the concept for accuracy before use.':'Cloudflare images are off. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in Railway.'):('Private Ollama · '+settings.model+' · Verify facts and marketplace requirements before saving.')
    run.disabled=image?!settings.image:!settings.text
    if(task==='competitor'&&!peers.length){note.textContent='Save this product and add a linked competitor first.';run.disabled=true}
    run.textContent=image?'Generate with Cloudflare':'Generate draft'
    output.replaceChildren()
  }
  select.onchange=configure
  configure()
  run.onclick=async()=>{
    const task=select.value, image=task==='image'
    if(!input.value.trim()){output.textContent='Add product details first.';return}
    if(image&&!confirm('Send the reviewed text to Cloudflare Workers AI for one concept image? Usage charges may apply.'))return
    run.disabled=select.disabled=input.disabled=true
    output.textContent='Generating… You can close the editor to discard the result.'
    try{
      await this.queue
      if(this.failed)throw Error('Resolve unsaved changes first.')
      const result=await this.request('/api/ai',{method:'POST',headers:{'Content-Type':'application/json','If-Match':this.revision},body:JSON.stringify({task,input:input.value,confirmed:image})})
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
