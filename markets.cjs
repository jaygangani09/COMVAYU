const {createHmac,timingSafeEqual,randomUUID}=require('node:crypto')
const {setTimeout:wait}=require('node:timers/promises')
const india='A21TJRUUN4KGV'
const amazon='https://sellingpartnerapi-eu.amazon.com'
const flip='https://api.flipkart.net'
const day=ms=>new Date(ms+19800000).toISOString().slice(0,10)
const clean=v=>typeof v==='string'&&v.trim()&&v.length<=250?v.trim():null
const lower=v=>v.trim().toLowerCase()
function ensure(ok){if(!ok)throw Error('Invalid marketplace response')}
function order(m,id,sku,date,qty,price,status){
  ensure(clean(id)&&clean(sku)&&clean(date)&&Number.isFinite(Date.parse(date))&&Number.isInteger(qty)&&qty>0&&qty<100000)
  ensure(Number.isFinite(price)&&price>=0&&price<1e9&&['Pending','Cancelled','Returned','RTO','Shipped','Delivered'].includes(status))
  return {Marketplace:m,'Order ID':id.trim(),SKU:sku.trim(),Date:day(Date.parse(date)),Quantity:String(qty),'Unit price':String(Math.round(price*100)/100),Status:status}
}
function offer(m,sku,seller,title,price,date){
  ensure(clean(sku)&&clean(seller)&&clean(title)&&Number.isFinite(price)&&price>0&&price<1e9)
  return {Marketplace:m,SKU:sku.trim(),Seller:seller.trim(),'Listing title':title.trim(),Price:String(Math.round(price*100)/100),Observed:date}
}
const key=r=>JSON.stringify([r.Marketplace,r['Order ID'],lower(r.SKU)])
const priceKey=r=>JSON.stringify([r.Marketplace,lower(r.SKU),lower(r.Seller),lower(r['Listing title']),r.Observed])
function combine(old={},batch){
  const rows=new Map((old.orders||[]).map(r=>[key(r),r]))
  const seen=new Set()
  for(const r of batch.orders||[]){
    ensure(!seen.has(key(r)))
    seen.add(key(r));rows.set(key(r),r)
  }
  const offers=new Map((old.offers||[]).map(r=>[priceKey(r),r]))
  for(const r of batch.offers||[])offers.set(priceKey(r),r)
  return {orders:[...rows.values()],offers:[...offers.values()]}
}
function merge(data,feed){
  const out=data||{1:[],2:[],3:[],4:[],6:[],7:[],history:[]}
  out.orders=combine(out,{orders:feed.orders}).orders
  for(const r of feed.offers){
    const products=out[1].filter(p=>p.Marketplace===r.Marketplace&&lower(p.SKU)===lower(r.SKU))
    if(products.length!==1)continue
    const id=products[0].id
    const old=out[2].find(x=>x['Product reference']===id&&x.Observed===r.Observed&&x.Seller===r.Seller&&x['Listing title']===r['Listing title'])
    if(old)old.Price=r.Price
    else{
      const {SKU,Marketplace,...fields}=r
      out[2].unshift({...fields,id:randomUUID(),'Product reference':id})
    }
  }
  return out
}
async function json(url,options,request){
  const res=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(20000)})
  if(!res.ok)throw Error('Provider rejected request')
  return res.json()
}
async function amazonToken(env,request=fetch){
  const body=new URLSearchParams({grant_type:'refresh_token',refresh_token:env.AMAZON_REFRESH_TOKEN,client_id:env.AMAZON_CLIENT_ID,client_secret:env.AMAZON_CLIENT_SECRET})
  const auth=await json('https://api.amazon.com/auth/o2/token',{method:'POST',body},request)
  ensure(cleanToken(auth.access_token))
  return {'x-amz-access-token':auth.access_token,'user-agent':'COMVAYU/1.0 (Language=JavaScript)'}
}
const cleanToken=v=>typeof v==='string'&&v.trim()
async function amazonOrders(headers,from,request=fetch){
  const orders=[]
  const params=new URLSearchParams({marketplaceIds:india,lastUpdatedAfter:from,includedData:'PROCEEDS',maxResultsPerPage:'100'})
  for(let page=0;page<30;page++){
    const data=await json(amazon+'/orders/2026-01-01/orders?'+params,{headers},request)
    for(const o of data.orders){
      const status=o.fulfillment.fulfillmentStatus
      for(const item of o.orderItems){
        const money=item.proceeds?.breakdowns?.find(x=>x.type==='ITEM')?.subtotal
        if(!money&&status==='PENDING')continue
        ensure(money?.currencyCode==='INR'&&money.amount!=null&&String(money.amount).trim())
        orders.push(order('Amazon',o.orderId,item.product.sellerSku,o.createdTime,item.quantityOrdered,Number(money.amount)/item.quantityOrdered,
          ({CANCELED:'Cancelled',CANCELLED:'Cancelled',SHIPPED:'Shipped',DELIVERED:'Delivered'})[status]||'Pending'))
      }
    }
    const next=data.pagination?.nextToken||data.nextToken
    if(!next)return {orders}
    params.set('paginationToken',next)
    await wait(550)
  }
  throw Error('Page limit')
}
async function amazonOffers(headers,skus,request=fetch){
  const offers=[]
  for(const sku of skus){
    ensure(clean(sku)&&!['.','..'].includes(sku))
    const url=amazon+'/products/pricing/v0/listings/'+encodeURIComponent(sku)+'/offers?MarketplaceId='+india+'&ItemCondition=New'
    const data=await json(url,{headers},request)
    for(const x of data.payload.Offers){
      if(x.MyOffer||!x.SellerId||x.ListingPrice?.CurrencyCode!=='INR')continue
      offers.push(offer('Amazon',sku,x.SellerId,'Amazon · new',x.ListingPrice.Amount,day(Date.now())))
    }
    if(skus.length>1)await wait(1100)
  }
  return {offers}
}
async function flipOrders(env,from,request=fetch){
  const basic=Buffer.from(env.FLIPKART_APP_ID+':'+env.FLIPKART_APP_SECRET).toString('base64')
  const auth=await json(flip+'/oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api,Default',{headers:{Authorization:'Basic '+basic}},request)
  ensure(cleanToken(auth.access_token))
  const headers={Authorization:'Bearer '+auth.access_token,'Content-Type':'application/json'}
  const orders=[]
  const states={preDispatch:['APPROVED','PACKING_IN_PROGRESS','PACKED','FORM_FAILED','READY_TO_DISPATCH'],postDispatch:['SHIPPED','DELIVERED','PICKUP_COMPLETE'],cancelled:['CANCELLED']}
  for(const [type,list] of Object.entries(states)){
    const body=JSON.stringify({filter:{type,states:list,orderDate:{from,to:new Date().toISOString()}},pageSize:20})
    let url=new URL('/sellers/v3/shipments/filter/',flip)
    for(let page=0;page<50;page++){
      const data=await json(url,page?{headers}:{headers,method:'POST',body},request)
      for(const shipment of data.shipments)for(const i of shipment.orderItems){
        orders.push(order('Flipkart',i.orderId,i.sku,i.orderDate,i.quantity,i.priceComponents.sellingPrice,
          ({CANCELLED:'Cancelled',SHIPPED:'Shipped',PICKUP_COMPLETE:'Shipped',DELIVERED:'Delivered',RETURNED:'Returned'})[i.status]||'Pending'))
      }
      if(!data.hasMore)break
      ensure(page<49&&cleanToken(data.nextPageUrl))
      url=new URL(data.nextPageUrl,flip)
      ensure(url.origin===flip&&url.pathname.startsWith('/sellers/v3/shipments/')&&!url.username&&!url.password)
    }
  }
  return {orders}
}
function partner(secret,time,sig,raw){
  ensure(secret?.length>=32&&/^\d{10}$/.test(time)&&Math.abs(Date.now()/1000-Number(time))<300&&/^[a-f0-9]{64}$/.test(sig))
  const digest=createHmac('sha256',secret).update(time+'.').update(raw).digest()
  ensure(timingSafeEqual(digest,Buffer.from(sig,'hex')))
  const {orders=[],offers=[]}=JSON.parse(raw)
  ensure(Array.isArray(orders)&&Array.isArray(offers)&&orders.length+offers.length>0)
  return combine({},{
    orders:orders.map(x=>order('Meesho',x.id,x.sku,x.date,x.quantity,x.unitPrice,x.status)),
    offers:offers.map(x=>offer('Meesho',x.sku,x.seller,x.title,x.price,day(Date.now())))
  })
}
module.exports={amazonToken,amazonOrders,amazonOffers,flipOrders,partner,combine,merge}
