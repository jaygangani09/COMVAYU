// Receipt quantities come exclusively from the stock journal.
const purchasing=(()=>{
  const money=typeof module==='undefined'?finance:require('./finance.js')
  function expect(value,message){if(!value)throw Error(message)}
  const validId=v=>typeof v==='string'&&/^[\w-]{1,80}$/.test(v)
  const label=(v,len=100)=>typeof v==='string'&&v.length<=len&&v.trim()===v&&!/[\r\n]/.test(v)
  const date=v=>label(v,10)&&/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v
  function read(data){
    const {suppliers=[],purchases=[],stock=[]}=data
    expect([suppliers,purchases,stock].every(Array.isArray),'Invalid purchasing records.')
    const directory=new Map(),names=new Set(),numbers=new Set(),orders=new Map(),refs=new Set()
    const products=new Map(data[1].map(p=>[p.id,p]))
    for(const s of suppliers){
      expect(validId(s.id)&&!directory.has(s.id)&&label(s.name)&&s.name&&label(s.contact,160)&&label(s.terms,160),'Check supplier details.')
      expect(!names.has(s.name.toLowerCase()),'Supplier name already exists.')
      names.add(s.name.toLowerCase())
      directory.set(s.id,s)
    }
    for(const [index,po] of purchases.entries()){
      expect(validId(po.id)&&!orders.has(po.id)&&directory.has(po.supplier),'Choose a supplier.')
      expect(label(po.number,48)&&po.number&&!numbers.has(po.number.toLowerCase()),'Enter a unique purchase order number.')
      numbers.add(po.number.toLowerCase())
      expect(date(po.date)&&(po.due===''||date(po.due)&&po.due>=po.date),'Expected date must be on or after the order date.')
      expect(typeof po.closed==='boolean'&&Array.isArray(po.lines)&&po.lines.length>0,'Add at least one product.')
      const lines=new Map()
      for(const l of po.lines){
        expect(products.has(l.product)&&!lines.has(l.product),'Choose each product once.')
        expect(Number.isInteger(l.units)&&l.units>0&&l.units<=9999999,'Enter 1 to 9,999,999 whole units.')
        expect(label(l.price,12)&&money.paise(l.price)!==null,'Enter a nonnegative unit price with up to two decimals.')
        lines.set(l.product,{...l,item:products.get(l.product),received:0,receipts:[],rate:money.paise(l.price)})
      }
      orders.set(po.id,{index,po,supplier:directory.get(po.supplier),lines})
    }
    for(const m of stock){
      if(m.purchase===undefined&&m.delivery===undefined)continue
      const line=orders.get(m.purchase)?.lines.get(m.product)
      expect(line&&m.type==='Receive'&&Number.isInteger(m.units)&&m.units>0&&label(m.delivery,60)&&m.delivery,'Invalid purchase receipt.')
      const k=JSON.stringify([m.purchase,m.product,m.delivery.toLowerCase()])
      expect(!refs.has(k),'Delivery reference already recorded for this product.')
      refs.add(k)
      line.received+=m.units
      expect(line.received<=line.units,'Receipt exceeds the outstanding quantity.')
      line.receipts.push(m)
    }
    return [...orders.values()].map(x=>{
      const lines=[...x.lines.values()]
      const received=lines.reduce((n,l)=>n+l.received,0)
      const ordered=lines.reduce((n,l)=>n+l.units,0)
      const status=ordered===received?'Received':x.po.closed?(received?'Closed short':'Cancelled'):received?'Partial':'Ordered'
      return {...x,lines,status,received,ordered,open:!x.po.closed&&received<ordered}
    })
  }
  function preserved(previous,next){
    const orders=new Map((next.purchases||[]).map(p=>[p.id,p]))
    const old=new Set()
    for(const p of previous.purchases||[]){
      const n=orders.get(p.id)
      if(!n||p.closed&&!n.closed||!require('node:util').isDeepStrictEqual({...p,closed:n.closed},n))return false
      if(p.closed)old.add(p.id)
    }
    return !(next.stock||[]).slice(previous.stock?.length||0).some(m=>old.has(m.purchase))
  }
  return {read,preserved}
})()
if(typeof module!=='undefined')module.exports=purchasing
