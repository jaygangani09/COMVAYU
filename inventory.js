// Shared by the browser and server. Balances are derived from the ordered journal.
function stockBalances(products, journal=[]){
  const result=new Map(products.map(p=>[p.id,{onHand:0,reserved:0,available:0,minimum:0,status:'Not counted'}]))
  const requireStock=(ok,message)=>{if(!ok)throw Error(message)}
  requireStock(Array.isArray(journal),'Invalid movement list.')
  const ids=new Set()
  for(const movement of journal){
    const {product,id,type,units,at,note}=movement
    const item=result.get(product)
    requireStock(item,'Select a catalog product.')
    requireStock(typeof id==='string'&&/^[\w-]{1,80}$/.test(id)&&!ids.has(id),'Duplicate or invalid movement.')
    ids.add(id)
    requireStock(typeof note==='string'&&note.length<=160&&typeof at==='string'&&new Date(at).toISOString()===at,'Check the movement date and note.')
    requireStock(Number.isInteger(units)&&units>=0&&units<=9999999,'Use whole units from 0 to 9,999,999.')
    requireStock(units>0||type==='Count'||type==='Set threshold','Enter at least one unit.')
    requireStock(item.status!=='Not counted'||type==='Count','Enter an opening count first.')
    switch(type){
      case 'Count': item.onHand=units;break
      case 'Receive': case 'Return': item.onHand+=units;break
      case 'Reserve': item.reserved+=units;break
      case 'Release': item.reserved-=units;break
      case 'Ship reserved': item.reserved-=units;item.onHand-=units;break
      case 'Ship': case 'Damage': item.onHand-=units;break
      case 'Set threshold': item.minimum=units;break
      default: throw Error('Unknown movement.')
    }
    requireStock(item.reserved>=0,'Not enough reserved units. Check the reservation quantity.')
    requireStock(item.onHand>=item.reserved,'Not enough available stock. Release reservations or check the count.')
    item.available=item.onHand-item.reserved
    item.status=item.available===0?'Out of stock':item.available<=item.minimum?'Low stock':'In stock'
    item.updated=at
  }
  return result
}
if(typeof module!=='undefined')module.exports=stockBalances
