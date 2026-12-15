// One daily aggregate per marketplace and campaign ID. Money is stored as INR strings.
const campaigns=(()=>{
  const {paise}=typeof module==='undefined'?finance:require('./finance.js')
  const fields=['Marketplace','Campaign ID','Campaign','Date','Impressions','Clicks','Orders','Spend','Sales','Budget']
  const channels=['Meesho','Flipkart','Shopify','Amazon','Other']
  const key=r=>JSON.stringify([r.Marketplace,r['Campaign ID'],r.Date])
  function check(r){
    if(!r||Object.keys(r).some(k=>!fields.includes(k))||fields.some(k=>typeof r[k]!=='string'||r[k]!==r[k].trim()||r[k].length>160))throw Error('Use the campaign template and limit fields to 160 characters.')
    if(!channels.includes(r.Marketplace))throw Error('Choose a supported marketplace.')
    for(const k of ['Campaign ID','Campaign'])if(!r[k]||/^[=+@-]|[\r\n]/.test(r[k]))throw Error('Check '+k+' and avoid formula prefixes.')
    if(!/^\d{4}-\d\d-\d\d$/.test(r.Date)||!Number.isFinite(Date.parse(r.Date))||new Date(r.Date).toISOString().slice(0,10)!==r.Date)throw Error('Enter a valid YYYY-MM-DD date.')
    for(const k of ['Impressions','Clicks','Orders'])if(!/^\d{1,10}$/.test(r[k]))throw Error(k+' must be a nonnegative whole number.')
    if(+r.Clicks>+r.Impressions)throw Error('Clicks exceed impressions.')
    for(const k of ['Spend','Sales','Budget'])if(!(k==='Budget'&&r[k]==='')&&paise(r[k])===null)throw Error(k+' must be nonnegative INR with up to two decimals.')
  }
  function validate(rows=[]){
    if(!Array.isArray(rows))return false
    const seen=new Set()
    try{
      for(const r of rows){
        check(r)
        if(seen.has(key(r)))return false
        seen.add(key(r))
      }
      return true
    }catch{return false}
  }
  function prepare(existing,[header,...lines]){
    const names=header.map(h=>h.toLowerCase())
    const positions=fields.map(k=>names.indexOf(k.toLowerCase()))
    if(fields.some((k,i)=>(positions[i]<0&&k!=='Budget')||names.lastIndexOf(k.toLowerCase())!==positions[i]))throw Error('Use the template headers once each. Budget is optional.')
    const entries=new Map(existing.map(r=>[key(r),r])),seen=new Set()
    let added=0,updated=0,unchanged=0
    for(const [i,line] of lines.entries()){
      try{
        if(line.length!==header.length)throw Error('Column count differs from header.')
        const r=Object.fromEntries(fields.map((k,j)=>[k,line[positions[j]]??'']))
        check(r)
        const id=key(r),old=entries.get(id)
        if(seen.has(id))throw Error('Repeated campaign day. Consolidate the rows first.')
        seen.add(id)
        if(old&&positions[9]<0)r.Budget=old.Budget
        if(!old)added++
        else if(fields.every(k=>old[k]===r[k]))unchanged++
        else updated++
        entries.set(id,r)
      }catch(e){throw Error('Row '+(i+2)+' · '+e.message)}
    }
    return {rows:[...entries.values()],added,updated,unchanged}
  }
  function total(rows){
    const x={Spend:0n,Sales:0n,Orders:0,Clicks:0,Impressions:0,Budget:0n,budgetDays:0,over:0}
    for(const r of rows){
      for(const k of ['Spend','Sales'])x[k]+=paise(r[k])
      for(const k of ['Orders','Clicks','Impressions'])x[k]+=Number(r[k])
      if(r.Budget!==''){
        x.Budget+=paise(r.Budget)
        x.budgetDays++
        if(paise(r.Spend)>paise(r.Budget))x.over++
      }
    }
    return x
  }
  function metrics(x){
    const ratio=(a,b,m=1)=>{
      if(!b)return ''
      const den=BigInt(b)
      const scaled=(BigInt(a)*BigInt(Math.round(m*100))+den/2n)/den
      return String(scaled/100n)+'.'+String(scaled%100n).padStart(2,'0')
    }
    return {'ROAS':ratio(x.Sales,x.Spend),'ACoS %':ratio(x.Spend,x.Sales,100),'CTR %':ratio(x.Clicks,x.Impressions,100),'CPC INR':ratio(x.Spend,x.Clicks,0.01),'Conversion %':ratio(x.Orders,x.Clicks,100),'Cost per order INR':ratio(x.Spend,x.Orders,0.01)}
  }
  return {key,fields,check,validate,prepare,total,metrics}
})()
if(typeof module!=='undefined')module.exports=campaigns
