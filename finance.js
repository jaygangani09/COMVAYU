// All arithmetic uses integer paise. Persist only decimal strings.
const finance=(()=>{
  const key=r=>JSON.stringify([r.Marketplace,r['Order ID'],r.SKU.trim().toLowerCase()])
  const version=r=>JSON.stringify([r.Status,r.Date,r.Quantity,r['Unit price']])
  function paise(value,signed=false){
    const s=String(value??'').trim()
    if(!/^-?\d{1,14}(\.\d{1,2})?$/.test(s)||(!signed&&s.startsWith('-')))return null
    const [whole,part='']=s.replace('-','').split('.')
    return (BigInt(whole)*100n+BigInt(part.padEnd(2,'0')))*(s.startsWith('-')?-1n:1n)
  }
  function decimal(n){
    if(n==null)return ''
    const a=n<0n?-n:n
    return (n<0n?'-':'')+(a/100n)+'.'+String(a%100n).padStart(2,'0')
  }
  function validate(orders,records=[]){
    if(!Array.isArray(records))return false
    const ids=new Set(orders.map(key))
    return records.every(s=>s&&ids.delete(s.key)&&typeof s.ref==='string'&&s.ref.trim()&&s.ref.length<=100&&
      typeof s.version==='string'&&s.version.length<=128&&typeof s.date==='string'&&/^\d{4}-\d\d-\d\d$/.test(s.date)&&
      Number.isFinite(Date.parse(s.date))&&new Date(s.date).toISOString().slice(0,10)===s.date&&
      ['cost','fees','adjustment','paid'].every(k=>typeof s[k]==='string'&&paise(s[k],k==='paid'||k==='adjustment')!==null))
  }
  function report(data){
    const sku=r=>JSON.stringify([r.Marketplace,r.SKU.trim().toLowerCase()])
    const products=new Map(data[1].map(p=>[sku(p),p]))
    const records=new Map((data.settlements||[]).map(s=>[s.key,s]))
    return (data.orders||[]).map((r,index)=>{
      const p=products.get(sku(r))
      const saved=records.get(key(r)),stale=saved&&saved.version!==version(r)
      const s=stale?null:saved
      const delivered=r.Status==='Delivered'
      const eligible=delivered||['Returned','RTO','Cancelled'].includes(r.Status)
      const amount=v=>paise(v)==null?null:paise(v)*BigInt(r.Quantity)
      const sales=delivered?amount(r['Unit price']):0n
      const cost=s?paise(s.cost):delivered?amount(p?.Cost):0n
      const fees=s?paise(s.fees):delivered?amount(p?.Fees):null
      const adjustment=s?paise(s.adjustment,true):0n
      const expected=fees===null?null:sales-fees+adjustment
      const profit=expected===null||cost===null?null:expected-cost
      const paid=s?paise(s.paid,true):null
      const difference=s?paid-expected:null
      const status=stale?'Review changes':!eligible?'Open order':s?(difference===0n?'Matched':'Difference'):!delivered?'Check charges':profit===null?'Missing inputs':'Estimated'
      return {r,index,saved,eligible,sales,cost,fees,adjustment,expected,profit,paid,difference,status}
    })
  }
  function sum(rows,k){return rows.reduce((n,x)=>n+(x[k]??0n),0n)}
  return {key,version,paise,decimal,validate,report,sum}
})()
if(typeof module!=='undefined')module.exports=finance
