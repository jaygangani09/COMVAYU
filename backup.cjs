const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash,randomUUID}=require('node:crypto')
const {gzipSync,gunzipSync}=require('node:zlib')
const root='comvayu/v1/'
const tables=['cv_users','cv_businesses','cv_members','cv_api_keys','cv_subscriptions','cv_payments','cv_pricing','cv_notifications','cv_images','cv_seller_services','cv_ai_usage','cv_audit']
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const objectPath=/^comvayu\/v1\/\d{13}-[a-f0-9-]{36}\/(manifest.json|[0-9]+\.gz|[a-f0-9]{64})$/
function bucket(){
  const sdk=require('@aws-sdk/client-s3')
  const get=k=>{const v=process.env['CV_BACKUP_'+k];if(!v)throw Error('Missing backup configuration');return v}
  const Bucket=get('BUCKET')
  const client=new sdk.S3Client({endpoint:get('ENDPOINT'),region:get('REGION'),credentials:{accessKeyId:get('ACCESS_KEY_ID'),secretAccessKey:get('SECRET_ACCESS_KEY')},requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED'})
  return {
    async put(Key,Body){await client.send(new sdk.PutObjectCommand({Bucket,Key,Body,ContentType:'application/octet-stream'}))},
    async get(Key){const result=await client.send(new sdk.GetObjectCommand({Bucket,Key}));return Buffer.from(await result.Body.transformToByteArray())},
    async list(){
      const keys=[]
      for await(const page of sdk.paginateListObjectsV2({client},{Bucket,Prefix:root})){
        for(const item of page.Contents||[])if(objectPath.test(item.Key))keys.push(item.Key)
      }
      return keys
    },
    async remove(Key){if(objectPath.test(Key))await client.send(new sdk.DeleteObjectCommand({Bucket,Key}))}
  }
}
async function capture(pool,folder,store){
  const prefix=root+Date.now()+'-'+randomUUID()+'/'
  const manifest={created:new Date().toISOString(),chunks:[],images:[]}
  async function write(name,bytes){
    const key=prefix+name
    await store.put(key,bytes)
    const digest=hash(bytes)
    if(hash(await store.get(key))!==digest)throw Error('Backup verification failed')
    return {name,digest}
  }
  const client=await pool.connect()
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    for(const table of tables){
      let after=table==='cv_images'?'':'0'
      for(;;){
        const {rows}=await client.query('SELECT id,row_to_json(t)::text AS record FROM '+table+' t WHERE id>$1 ORDER BY id LIMIT '+(['cv_users','cv_businesses'].includes(table)?1:500),[after])
        if(!rows.length)break
        const chunk=await write(manifest.chunks.length+'.gz',gzipSync('['+rows.map(r=>r.record).join(',')+']'))
        manifest.chunks.push({...chunk,table,count:rows.length})
        after=rows.at(-1).id
        if(table==='cv_images')for(const row of rows){
          if(!/^[a-f0-9]{64}$/.test(row.id))throw Error('Invalid image ID')
          const bytes=await fs.readFile(path.join(folder,row.id))
          if(bytes.length!==JSON.parse(row.record).bytes)throw Error('Unexpected image size')
          manifest.images.push(await write(row.id,bytes))
        }
      }
    }
    await client.query('COMMIT')
  }catch(e){await client.query('ROLLBACK');throw e}
  finally{client.release()}
  await write('manifest.json',Buffer.from(JSON.stringify(manifest)))
  return prefix
}
async function restore(pool,folder,store,prefix){
  if(!objectPath.test(prefix+'manifest.json'))throw Error('Invalid backup prefix')
  if((await fs.readdir(folder)).length)throw Error('Recovery directory must be empty')
  const manifest=JSON.parse(await store.get(prefix+'manifest.json'))
  const client=await pool.connect()
  async function read(item){
    const bytes=await store.get(prefix+item.name)
    if(hash(bytes)!==item.digest)throw Error('Backup checksum mismatch')
    return bytes
  }
  try{
    await client.query('BEGIN')
    await client.query('LOCK TABLE cv_users,cv_businesses,cv_members,cv_api_keys,cv_subscriptions,cv_payments,cv_pricing,cv_notifications,cv_images,cv_seller_services,cv_ai_usage,cv_audit IN ACCESS EXCLUSIVE MODE')
    for(const table of tables){
      if((await client.query('SELECT 1 FROM '+table+' LIMIT 1')).rowCount)throw Error('Recovery database must be empty')
    }
    await client.query('ALTER TABLE cv_users DISABLE TRIGGER cv_account_activity')
    await client.query('ALTER TABLE cv_images DISABLE TRIGGER cv_image_activity')
    for(const c of manifest.chunks){
      if(!tables.includes(c.table)||!/^\d+\.gz$/.test(c.name))throw Error('Invalid backup chunk')
      const result=await client.query('INSERT INTO '+c.table+' OVERRIDING SYSTEM VALUE SELECT * FROM json_populate_recordset(NULL::'+c.table+',$1::json)',[gunzipSync(await read(c)).toString()])
      if(result.rowCount!==c.count)throw Error('Recovery count mismatch')
    }
    const ids=new Set((await client.query('SELECT id FROM cv_images')).rows.map(x=>x.id))
    for(const image of manifest.images){
      if(!/^[a-f0-9]{64}$/.test(image.name)||!ids.delete(image.name))throw Error('Unexpected image')
      await fs.writeFile(path.join(folder,image.name),await read(image),{flag:'wx',mode:0o600})
    }
    if(ids.size)throw Error('Missing images')
    for(const t of ['cv_users','cv_businesses','cv_members','cv_api_keys','cv_subscriptions','cv_payments','cv_pricing','cv_notifications','cv_seller_services','cv_ai_usage','cv_audit'])await client.query("SELECT setval(pg_get_serial_sequence('"+t+"','id'),coalesce(max(id),0)+1,false) FROM "+t)
    await client.query('UPDATE cv_businesses SET approved=false,verified=NULL')
    await client.query('UPDATE cv_api_keys SET revoked=now() WHERE revoked IS NULL')
    await client.query('UPDATE cv_notifications SET delivery=NULL')
    await client.query('UPDATE cv_seller_services SET enabled=false')
    await client.query('UPDATE cv_users SET session_version=session_version+1')
    await client.query('ALTER TABLE cv_users ENABLE TRIGGER cv_account_activity')
    await client.query('ALTER TABLE cv_images ENABLE TRIGGER cv_image_activity')
    await client.query('COMMIT')
  }catch(e){await client.query('ROLLBACK');throw e}
  finally{client.release()}
}
async function daily(pool,folder,store,now=Date.now()){
  const keys=await store.list()
  const timestamp=k=>Number(k.slice(root.length,root.length+13))
  const completed=keys.filter(k=>k.endsWith('/manifest.json')).sort()
  const latest=completed.at(-1)
  if(latest&&timestamp(latest)>now-86400000)return latest
  const prefix=await capture(pool,folder,store)
  console.log('COMVAYU daily backup read-back verified')
  for(const k of keys)if(timestamp(k)<now-7*86400000)await store.remove(k)
  return prefix+'manifest.json'
}
module.exports={capture,restore,daily,bucket}
if(require.main===module){
  const {Pool}=require('pg')
  const op=process.argv[2]
  async function main(){
    const store=bucket()
    if(op==='list')return console.log((await store.list()).filter(k=>k.endsWith('/manifest.json')))
    const recovery=op==='restore'
    const url=process.env[recovery?'RECOVERY_DATABASE_URL':'DATABASE_URL']
    if(!url||!['backup','restore'].includes(op))throw Error('Missing command or database')
    if(recovery&&(!new URL(url).pathname.endsWith('_recovery')||url===process.env.DATABASE_URL||process.env.RAILWAY_ENVIRONMENT_NAME==='production'))throw Error('Use an isolated _recovery database')
    const pool=new Pool({connectionString:url})
    try{
      if(recovery)await restore(pool,process.env.RECOVERY_IMAGE_DIR,store,process.argv[3])
      else console.log(await capture(pool,process.env.IMAGE_DIR||'/data/images',store))
    }finally{await pool.end()}
  }
  main().catch(e=>{console.error('Backup command failed',e.code||e.name);process.exitCode=1})
}
