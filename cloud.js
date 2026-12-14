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
