const http = require('node:http')
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, scrypt, timingSafeEqual, createHash } = require('node:crypto')
const derive = require('node:util').promisify(scrypt)
const fs = require('node:fs')
const path = require('node:path')
const token = () => randomBytes(32).toString('hex')
const hash = s => createHash('sha256').update(s).digest()
const MB = 1024*1024
const lifetime = 12*3600
function check(condition, status, message) {
  if (!condition) throw Object.assign(new Error(message), {status})
}
function valid(data) {
  const groups=[1,2,3,4,6,7]
  if(!data || !Array.isArray(data.history) || !groups.every(n=>Array.isArray(data[n]) &&
    data[n].every(r=>r && typeof r==='object' && !Array.isArray(r))))return false
  const ids=new Set(data[1].map(p=>p.id))
  return ids.size===data[1].length && data[1].every(p=>typeof p.id==='string' && /^[\w-]{1,80}$/.test(p.id)
    && typeof p.SKU==='string' && typeof p.Product==='string' && ['Title','Keyword'].every(k=>!p[k]||typeof p[k]==='string')) &&
    [2,3,4,6].every(n=>data[n].every(r=>ids.has(r['Product reference']))) &&
    data.history.every(h=>h && typeof h.day==='string' && Array.isArray(h.rows) && h.rows.every(r=>r && Number.isFinite(r.quality)))
}
async function body(req, limit, binary=false) {
  const chunks=[]
  let size=0
  for await(const chunk of req){
    size+=chunk.length
    check(size<=limit,413,'Upload too large')
    chunks.push(chunk)
  }
  const data=Buffer.concat(chunks)
  if(binary)return data
  try{return JSON.parse(data)}catch{check(false,400,'Invalid JSON')}
}
function createApp(file,invite,secure=true){
  const db=new DatabaseSync(file)
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users(
      id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, digest BLOB NOT NULL,
      revision TEXT NOT NULL, workspace TEXT);
    CREATE TABLE IF NOT EXISTS sessions(
      digest BLOB PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS images(
      id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id), mime TEXT NOT NULL, content BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS image_owner ON images(owner);
  `)
  const sql=s=>db.prepare(s)
  const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8')
  const dashboard=read('index.html').replace('<script>','<script>window.requireCloud=true</script><script src="/cloud.js"></script><script>')
  const login=read('login.html'), client=read('cloud.js')
  let busy=0
  const attempts=new Map()
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'")
    function send(value,type='application/json'){
      res.setHeader('Content-Type',type)
      res.end(type==='application/json'?JSON.stringify(value):value)
    }
    try{
      const route=req.method+' '+req.url
      const sid=hash(req.headers.cookie?.match(/(?:^|; *)cv_session=([a-f0-9]{64})(?:;|$)/)?.[1]||'')
      const cookie=(v,age)=>res.setHeader('Set-Cookie','cv_session='+v+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''))
      const now=Date.now()
      if(req.method!=='GET'){
        check(req.headers['x-comvayu']==='1' && (!req.headers.origin || req.headers.origin===(secure?'https://':'http://')+req.headers.host),403,'Request blocked')
      }
      if(route==='GET /health')return send({ok:sql('SELECT 1 AS ok').get().ok===1})
      if(route==='POST /api/logout'){
        sql('DELETE FROM sessions WHERE digest=?').run(sid)
        cookie('',0)
        return send({ok:true})
      }
      if(route==='POST /api/signup'||route==='POST /api/login'){
        const signup=route.endsWith('signup')
        const input=await body(req,4096)
        const name=String(input?.name||'').trim().toLowerCase()
        check(/^[a-z0-9._-]{3,48}$/.test(name)&&typeof input.password==='string'&&input.password.length>=12&&input.password.length<=256,400,'Use a valid username and a password of 12–256 characters.')
        for(const [key,a] of attempts)if(a.until<now)attempts.delete(key)
        const a=attempts.get(name)||{count:0,until:now+600000}
        attempts.set(name,a)
        check(++a.count<=10 && busy<3 && attempts.size<5000,429,'Too many attempts. Try again later.')
        if(signup)check(invite && timingSafeEqual(hash(invite),hash(String(input.invite||''))),403,'A valid workspace invitation is required.')
        const old=sql('SELECT id,salt,digest FROM users WHERE name=?').get(name)
        const salt=old?.salt||token()
        let digest
        busy++
        try{digest=await derive(input.password,salt,64,{N:32768,r:8,p:3,maxmem:64*MB})}finally{busy--}
        let owner=old?.id
        if(signup){
          const result=sql('INSERT OR IGNORE INTO users(name,salt,digest,revision) VALUES(?,?,?,?)').run(name,salt,digest,token())
          check(result.changes,409,'Username already registered.')
          owner=result.lastInsertRowid
        }else check(old&&timingSafeEqual(digest,old.digest),401,'Incorrect username or password.')
        attempts.delete(name)
        const key=token()
        sql('DELETE FROM sessions WHERE expires<=? OR digest=?').run(now,sid)
        sql('INSERT INTO sessions VALUES(?,?,?)').run(hash(key),owner,now+lifetime*1000)
        cookie(key,lifetime)
        return send({ok:true})
      }
      const user=sql('SELECT u.id,u.name,u.revision FROM sessions s JOIN users u ON s.owner=u.id WHERE s.digest=? AND expires>?').get(sid,now)
      if(route==='GET /'||route==='GET /index.html')return send(user?dashboard:login,'text/html; charset=utf-8')
      check(user,401,'Session expired. Sign in again.')
      if(route==='GET /cloud.js')return send(client,'text/javascript; charset=utf-8')
      if(route==='GET /api/workspace')return send({name:user.name,revision:user.revision,data:JSON.parse(sql('SELECT workspace FROM users WHERE id=?').get(user.id).workspace)})
      if(route==='PUT /api/workspace'){
        const payload=await body(req,4*MB)
        check(valid(payload?.data),400,'Invalid workspace or missing product reference.')
        const revision=token()
        const result=sql('UPDATE users SET workspace=?,revision=? WHERE id=? AND revision=?').run(JSON.stringify(payload.data),revision,user.id,String(payload.revision))
        check(result.changes,409,'Workspace changed in another tab. Download your changes before reloading.')
        return send({revision})
      }

      if(route==='GET /api/images'){
        return send(sql('SELECT id,length(content) AS bytes FROM images WHERE owner=? ORDER BY rowid DESC').all(user.id))
      }
      if(route==='POST /api/images'){
        const bytes=await body(req,5*MB,true)
        const mime=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':bytes.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null
        check(mime,415,'Choose a PNG, JPEG or WebP image.')
        check(req.headers['if-match']===user.revision,409,'Reload this workspace before uploading.')
        check(sql('SELECT coalesce(sum(length(content)),0) AS used FROM images WHERE owner=?').get(user.id).used+bytes.length<=50*MB,413,'Image quota reached (50 MB).')
        const id=token()
        sql('INSERT INTO images VALUES(?,?,?,?)').run(id,user.id,mime,bytes)
        return send({url:'/api/images/'+id})
      }
      const image=req.url.match(/^\/api\/images\/([a-f0-9]{64})$/)

      if(image && req.method==='DELETE'){
        const current=sql('SELECT workspace,revision FROM users WHERE id=?').get(user.id)
        check(req.headers['if-match']===current.revision,409,'Reload your workspace first.')
        check(!current.workspace?.includes(image[1]),409,'This image is still linked to a record.')
        check(sql('DELETE FROM images WHERE id=? AND owner=?').run(image[1],user.id).changes,404,'Image unavailable')
        return send({ok:true})
      }
      if(image && req.method==='GET'){
        const row=sql('SELECT mime,content FROM images WHERE id=? AND owner=?').get(image[1],user.id)
        check(row,404,'Image unavailable')
        res.setHeader('Cross-Origin-Resource-Policy','same-origin')
        return send(Buffer.from(row.content),row.mime)
      }
      check(false,404,'Not found')
    }catch(e){
      res.statusCode=e.status||500
      if(!e.status)console.error(e.code||'Request error')
      send({error:e.status?e.message:'Unable to complete request.'})
    }
  })
  server.on('close',()=>db.close())
  return server
}
module.exports={createApp}
if(require.main===module){
  const prod=process.env.NODE_ENV==='production'
  if(prod && !fs.readFileSync('/proc/self/mountinfo','utf8').includes(' /data '))throw Error('Persistent /data mount required')
  createApp(prod?'/data/comvayu.sqlite':'./local.sqlite',process.env.COMVAYU_INVITE,prod)
    .listen(Number(process.env.PORT||8080),prod?'0.0.0.0':'127.0.0.1',()=>console.log('COMVAYU ready'))
}
