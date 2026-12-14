const {test}=require('node:test')
const assert=require('node:assert/strict')
const {generate,assist}=require('./ai.cjs')
process.env.OLLAMA_URL='http://ollama.invalid:11434'
test('all text tasks use only private Ollama and return selected fields',async()=>{
 for(const task of ['listing','keywords','photo','competitor','quality','growth']){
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
 process.env.OPENAI_API_KEY='mock'
 await assert.rejects(assist(null,{}, {task:'image',input:'mug'},(ok,status)=>assert.ok(ok,String(status))),/503/)
 const result=await generate('image','blue mug',async(url,opts)=>{
   assert.equal(url,'https://api.openai.com/v1/images/generations')
   assert.equal(JSON.parse(opts.body).prompt,'blue mug')
   return {ok:true,json:async()=>({data:[{b64_json:'AA=='}]})}
 })
 assert.equal(result.image,'AA==')
})
