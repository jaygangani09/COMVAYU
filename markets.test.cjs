const test=require('node:test')
const assert=require('node:assert/strict')
const m=require('./markets.cjs')
const reply=data=>({ok:true,json:async()=>data})
const date='2026-12-01T20:00:00Z'
test('Amazon INR order, matching competitor and idempotent merge',async()=>{
  const batch=await m.amazonOrders({},date,async url=>{
    assert.match(url,/marketplaceIds=A21TJRUUN4KGV/)
    return reply({orders:[{orderId:'1',createdTime:date,fulfillment:{fulfillmentStatus:'SHIPPED'},orderItems:[{quantityOrdered:2,product:{sellerSku:'A'},proceeds:{breakdowns:[{type:'ITEM',subtotal:{currencyCode:'INR',amount:'509'}}]}}]}]})
  })
  assert.equal(batch.orders[0]['Unit price'],'254.5')
  assert.equal(batch.orders[0].Date,'2026-12-02')
  const x={SellerId:'B',ListingPrice:{Amount:200,CurrencyCode:'INR'}}
  const feed=await m.amazonOffers({},['A'],async()=>reply({payload:{Offers:[x,{...x,MyOffer:true}]}}))
  assert.equal(feed.offers.length,1)
  const all=m.combine(batch,feed)
  const d=m.merge({1:[{id:'p',Marketplace:'Amazon',SKU:'a'}],2:[]},all)
  m.merge(d,all)
  assert.equal(d.orders.length,1)
  assert.equal(d[2].length,1)
  assert.equal(d[2][0]['Product reference'],'p')
})
test('Flipkart dispatch states and pagination origin',async()=>{
  const token=reply({access_token:'test'})
  const result=await m.flipOrders({},date,async(url,o)=>{
    if(!o.body)return token
    const {filter}=JSON.parse(o.body)
    return reply({shipments:filter.type==='postDispatch'?[{orderItems:[{orderId:'1',sku:'a',quantity:1,status:'DELIVERED',orderDate:date,priceComponents:{sellingPrice:25}}]}]:[]})
  })
  assert.equal(result.orders[0].Status,'Delivered')
  await assert.rejects(m.flipOrders({},date,async(url,o)=>o.body?reply({shipments:[],hasMore:true,nextPageUrl:'https://example.invalid/'}):token))
})
test('Meesho bridge rejects invalid signatures and strips unrelated fields',()=>{
  const raw=Buffer.from(JSON.stringify({orders:[{id:'M',sku:'a',date,quantity:1,unitPrice:250,status:'Pending',phone:'private'}]}))
  const secret='a'.repeat(32),time=String(Math.floor(Date.now()/1000))
  const sig=require('node:crypto').createHmac('sha256',secret).update(time+'.').update(raw).digest('hex')
  assert.throws(()=>m.partner(secret,time,'0'.repeat(64),raw))
  assert.ok(!JSON.stringify(m.partner(secret,time,sig,raw)).includes('private'))
})
