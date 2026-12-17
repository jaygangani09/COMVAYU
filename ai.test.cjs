const {test}=require('node:test')
const assert=require('node:assert/strict')
const {generate,assist}=require('./ai.cjs')
process.env.OLLAMA_URL='http://ollama.invalid:11434'
test('all text tasks use only private Ollama and return selected fields',async()=>{
 for(const task of ['listing','keywords','photo','competitor','quality','growth','forecast']){
   const {draft}=await generate(task,'Blue mug',async(url,opts)=>{
     assert.equal(String(url),'http://ollama.invalid:11434/api/chat')
     const body=JSON.parse(opts.body)
     assert.equal(body.messages[1].content,'Blue mug')
     const data=Object.fromEntries(body.format.required.map(k=>[k,'example']))
     return {ok:true,json:async()=>({message:{content:JSON.stringify({...data,extra:'hidden'})}})}
   })
   assert.equal(draft.extra,undefined)
   assert.ok(Object.values(draft).length)
 }
})
test('invalid output is rejected and image generation requires confirmation',async()=>{
 await assert.rejects(generate('listing','mug',async()=>({ok:true,json:async()=>({message:{content:'{}'}})})))
 delete process.env.CLOUDFLARE_API_TOKEN
 await assert.rejects(generate('image','mug'),/credentials missing/)
 process.env.CLOUDFLARE_ACCOUNT_ID='a'.repeat(32)
 process.env.CLOUDFLARE_API_TOKEN='mock'
 await assert.rejects(assist(null,{}, {task:'image',input:'mug'},(ok,status)=>assert.ok(ok,String(status))),/503/)
 const image=Buffer.from([255,216,255,224,0,255,217]).toString('base64')
 const result=await generate('image','blue mug',async(url,opts)=>{
   assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/'+'a'.repeat(32)+'/ai/run/@cf/black-forest-labs/flux-1-schnell')
   assert.deepEqual(JSON.parse(opts.body),{prompt:'blue mug',steps:4})
   assert.equal(opts.headers.Authorization,'Bearer mock')
   return {ok:true,json:async()=>({success:true,result:{image}})}
 })
 assert.equal(result.image,image)
 await assert.rejects(generate('image','mug',async()=>({ok:false,status:403})),/rejected/)
 await assert.rejects(generate('image','mug',async()=>({ok:true,json:async()=>({success:true,result:{image:'AAAAAA=='}})})),/Invalid JPEG/)
})
test('uploaded photos go to Workers AI with the selected task and no account fields',async()=>{
 const {withPhoto}=require('./ai.cjs')
 process.env.CLOUDFLARE_ACCOUNT_ID='b'.repeat(32)
 process.env.CLOUDFLARE_API_TOKEN='mock'
 const photo='/9j/4AD/2Q=='
 for(const task of ['listing','keywords','quality','competitor','growth','photo','custom']){
   const result=await withPhoto(task,'Test product',photo,async(url,opts)=>{
     assert.ok(url.endsWith('/ai/v1/chat/completions'))
     const content=JSON.parse(opts.body).messages[1].content
     assert.ok(content[0].text.endsWith('Test product'))
     assert.equal(content[1].image_url.url,'data:image/jpeg;base64,'+photo)
     return {ok:true,json:async()=>({choices:[{message:{content:'Test answer'}}]})}
   })
   assert.equal(result.answer,'Test answer')
 }
 const generated=await withPhoto('image','Studio light',photo,async(url,opts)=>{
   assert.ok(url.endsWith('/flux-2-klein-4b'))
   assert.equal(opts.body.get('prompt'),'Studio light')
   assert.equal(opts.body.get('input_image_0').type,'image/jpeg')
   return {ok:true,json:async()=>({result:{image:photo}})}
 })
 assert.equal(generated.image,photo)
 let attempts=0
 await withPhoto('image','Studio light',photo,async(url,opts)=>{
   if(++attempts===1)return Response.json({errors:[{code:3030,message:'prompt is required'}]},{status:400})
   const form=await new Response(opts.body,{headers:opts.headers}).formData()
   assert.equal(form.get('prompt'),'Studio light')
   assert.equal(Buffer.from(await form.get('input_image_0').arrayBuffer()).toString('base64'),photo)
   return Response.json({result:{image:photo}})
 })
 assert.equal(attempts,2)
 const check=(ok,status)=>assert.ok(ok,String(status))
 await assert.rejects(assist(null,{},{task:'custom',input:'test',photo},check),/503/)
 await assert.rejects(assist(null,{},{task:'custom',input:'test',photo:'invalid',confirmed:true},check),/400/)
})
