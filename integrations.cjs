'use strict'
const balances=require('./inventory.js')
const {key:orderKey}=require('./finance.js')
const {isDeepStrictEqual}=require('node:util')
const resources=['products','inventory','orders']
const scopes=[...resources.map(name=>name+':read'),'orders:import']
const fields={orderId:'Order ID',sku:'SKU',marketplace:'Marketplace',date:'Date',quantity:'Quantity',unitPrice:'Unit price',status:'Status'}
const projectOrder=r=>Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,r[v]]))
const safe=v=>typeof v==='string'||typeof v==='number'?String(v):''
module.exports=async function integrations({billing,sql,one,redis,check,body,token,hash,locked,teams,valid,notifications,administration}){
  await sql(`CREATE TABLE IF NOT EXISTS cv_api_keys(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    business bigint NOT NULL REFERENCES cv_businesses(id) ON DELETE CASCADE,
    label text NOT NULL, digest bytea UNIQUE NOT NULL, suffix text NOT NULL,
    scopes text[] NOT NULL, created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL,
    last_used timestamptz, revoked timestamptz);
    CREATE INDEX IF NOT EXISTS cv_key_business ON cv_api_keys(business)`)
  const digest=value=>hash('public-api:'+value)
  async function manage(actor,req){
    const selected=req.headers['x-business']
    const id=selected||(await teams.list(actor)).businesses.find(b=>b.home)?.id
    const business=await teams.resolve(actor,id)
    check(business.role==='Owner',403,'Only the business owner can manage API keys.')
    if(req.method==='GET'){
      const keys=await sql(`SELECT id,label,suffix,scopes,created,last_used,expires FROM cv_api_keys
        WHERE business=$1 AND revoked IS NULL AND expires>now() ORDER BY id DESC`,id)
      return {business:business.name,scopes,keys:keys.rows}
    }
    const input=await body(req,2048)||{}
    return locked(actor.id,async(_,q)=>{
      const log=action=>q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',actor.id,'API key '+action+' · '+business.name)
      if(input.action==='revoke'){
        check(typeof input.id==='string'&&/^[1-9]\d{0,17}$/.test(input.id),400,'Choose a key.')
        const result=await q('UPDATE cv_api_keys SET revoked=now() WHERE business=$1 AND id=$2 AND revoked IS NULL',id,input.id)
        check(result.rowCount,404,'Key unavailable.')
        await log('revoked #'+input.id)
        return {ok:true}
      }
      const {label,permissions,days}=input
      check(await billing.allowed(actor.id,'API',q),403,'Public API unavailable on this plan.')
      check(input.action==='create'&&typeof label==='string'&&label.trim()&&label.length<=60&&[7,30,90].includes(days),400,'Choose a label and expiry.')
      check(Array.isArray(permissions)&&permissions.length&&permissions.every(p=>scopes.includes(p))&&new Set(permissions).size===permissions.length,400,'Select valid permissions.')
      const active=await q('SELECT id FROM cv_api_keys WHERE business=$1 AND revoked IS NULL AND expires>now()',id)
      check(active.rowCount<10,409,'Revoke an existing key first. Each business can have 10 active keys.')
      const secret='cv_live_'+token()
      const created=await q(`INSERT INTO cv_api_keys(business,label,digest,suffix,scopes,expires)
        VALUES($1,$2,$3,$4,$5,now()+$6::int*interval '1 day') RETURNING id`,id,label.trim(),digest(secret),secret.slice(-6),permissions,days)
      await log('created #'+created.rows[0].id+' · '+permissions.join(', '))
      return {secret}
    })
  }
  async function route(req,res){
    const [path,query='']=req.url.split('?')
    const name=path.slice('/api/v1/'.length)
    const write=req.method==='POST'&&name==='orders'
    check(resources.includes(name),404,'Unknown resource.')
    check(write||req.method==='GET',405,'Method not allowed.')
    const secret=/^Bearer (cv_live_[a-f0-9]{64})$/i.exec(req.headers.authorization||'')?.[1]
    check(secret,401,'Bearer key required.')
    const key=await one(`SELECT k.id,k.scopes,k.business,u.id AS owner,u.access_policy
      FROM cv_api_keys k JOIN cv_businesses b ON k.business=b.id JOIN cv_users u ON u.id=b.owner
      WHERE k.digest=$1 AND k.revoked IS NULL AND k.expires>now()`,digest(secret))
    check(key,401,'Invalid or expired API key.')
    const rate='cv:public-rate:'+key.id
    const [count]=await redis.multi().incr(rate).expire(rate,60,'NX').exec()
    res.setHeader('X-RateLimit-Remaining',Math.max(0,120-count))
    if(count>120)res.setHeader('Retry-After','60')
    check(count<=120,429,'Request limit reached.')
    check(key.scopes.includes(write?'orders:import':name+':read'),403,'Missing permission.')
    check(!(await administration.settings()).maintenance,503,'Maintenance in progress.')
    check(await billing.allowed(key.owner,'API'),403,'Public API unavailable on this plan.')
    const owner={id:key.owner,access_policy:key.access_policy}
    const b=await teams.resolve(owner,key.business)
    check(b.role==='Owner',403,'Business unavailable.')
    const table=b.original?'cv_users':'cv_businesses',id=b.original?key.owner:key.business
    const touch=q=>q('UPDATE cv_api_keys SET last_used=now() WHERE id=$1 AND revoked IS NULL AND expires>now()',key.id)
    if(write){
      check(!query&&req.headers['content-type']?.split(';')[0]==='application/json',400,'Send JSON without query parameters.')
      const input=await body(req,256000)
      check(Array.isArray(input?.items)&&input.items.length>0&&input.items.length<=100,400,'Supply 1–100 order lines.')
      const incoming=input.items.map(row=>{
        check(row&&Object.keys(row).length===7&&Object.keys(fields).every(k=>typeof row[k]==='string'&&row[k].trim()===row[k]&&row[k]),400,'Supply all seven order fields as trimmed strings.')
        return Object.fromEntries(Object.entries(fields).map(([k,v])=>[v,row[k]]))
      })
      const empty={1:[],2:[],3:[],4:[],6:[],7:[],history:[]}
      check(valid({...empty,orders:incoming}),400,'Invalid or duplicate order lines.')
      return locked(key.owner,async(_,q)=>{
        const current=(await q('SELECT access_policy FROM cv_users WHERE id=$1',key.owner)).rows[0]
        await teams.resolve({...owner,...current},key.business,true,q)
        check((await touch(q)).rowCount,401,'Key is no longer active.')
        const row=(await q('SELECT workspace'+(b.original?', market_feed':'')+' FROM '+table+' WHERE id=$1 FOR UPDATE',id)).rows[0]
        check(!row.market_feed,409,'Open the workspace to apply pending marketplace updates first.')
        const previous=row.workspace||empty
        const existing=new Map((previous.orders||[]).map(r=>[orderKey(r),r]))
        const fresh=incoming.filter(r=>{
          const old=existing.get(orderKey(r))
          check(!old||isDeepStrictEqual(projectOrder(old),projectOrder(r)),409,'A line already exists with different values. Nothing imported.')
          return !old
        })
        if(fresh.length){
          const data={...previous,orders:[...(previous.orders||[]),...fresh]}
          const encoded=JSON.stringify(data)
          check(Buffer.byteLength(encoded)<3900000,413,'Workspace capacity reached.')
          check(valid(data),400,'Invalid order data.')
          await q('UPDATE '+table+' SET workspace=$1,revision=$2 WHERE id=$3',encoded,token(),id)
          await notifications.workspace(q,key.owner,previous,data,b.name)
          await q('INSERT INTO cv_audit(owner,event) VALUES($1,$2)',key.owner,'API order import · '+b.name+' · key #'+key.id+' · '+fresh.length+' lines')
        }
        return {imported:fresh.length,unchanged:incoming.length-fresh.length}
      })
    }
    const params=new URLSearchParams(query)
    check([...params.keys()].every(k=>['limit','offset','version'].includes(k)&&params.getAll(k).length===1),400,'Unknown or repeated parameter.')
    const limit=params.get('limit')??'50',offset=params.get('offset')??'0'
    check(/^[1-9]\d{0,2}$/.test(limit)&&+limit<=100&&/^\d{1,7}$/.test(offset),400,'Invalid page parameters.')
    const row=await one('SELECT workspace,revision FROM '+table+' WHERE id=$1',id)
    const version=hash('snapshot:'+row.revision).toString('hex')
    check(!params.has('version')||params.get('version')===version,409,'Data changed. Restart pagination.')
    const data=row.workspace||{},products=data[1]||[],orders=data.orders||[]
    const list=name==='orders'?orders:products
    const stock=name==='inventory'?balances(products,data.stock):null
    const items=list.slice(+offset,+offset+Number(limit)).map(x=>{
      if(name==='orders')return projectOrder(x)
      const base={id:x.id,sku:x.SKU,marketplace:safe(x.Marketplace)}
      if(stock)return {...base,...stock.get(x.id)}
      return {...base,product:x.Product,category:safe(x.Category),price:safe(x.Price)}
    })
    check((await touch(sql)).rowCount,401,'Key is no longer active.')
    return {items,total:list.length,nextOffset:+offset+items.length<list.length?+offset+items.length:null,version}
  }
  return {manage,route}
}
