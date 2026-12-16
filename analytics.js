'use strict'
const analytics=(()=>{
  const money=typeof module==='undefined'?finance:require('./finance.js')
  const ads=typeof module==='undefined'?campaigns:require('./campaigns.js')
  const sources={
    Sales:{groups:['Marketplace','Month','Day','SKU','Category','Status'],columns:['Sales INR','Orders','Delivered units','Profit INR','Margin %','Fees INR','Returned lines','Cancelled lines','Order lines','Missing profit']},
    Advertising:{groups:['Marketplace','Month','Day','Campaign'],columns:['Spend INR','Attributed sales INR','ROAS','Clicks','Impressions','Ad orders','CTR %','Conversion %','CPC INR','ACoS %','Cost per order INR']}
  }
  const periods=['All dates','Last 7 days','Last 30 days','Last 90 days','Custom dates']
  const statuses=['Pending','Shipped','Delivered','Returned','Cancelled','RTO']
  const channels=['Meesho','Flipkart','Shopify','Amazon','Other']
  const day=86400000
  const iso=ms=>new Date(ms).toISOString().slice(0,10)
  const dateOK=v=>typeof v==='string'&&/^[1-9]\d{3}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&iso(Date.parse(v))===v
  function defaults(source='Sales'){
    return {name:'',source,period:periods[0],from:'',to:'',channel:'',status:'',search:'',group:'Marketplace',columns:sources[source].columns.slice(0,4)}
  }
  function valid(r){
    return r&&typeof r.source==='string'&&Object.hasOwn(sources,r.source)&&sources[r.source].groups.includes(r.group)&&
      Array.isArray(r.columns)&&r.columns.length>0&&new Set(r.columns).size===r.columns.length&&r.columns.every(c=>sources[r.source].columns.includes(c))&&
      (r.chart===undefined||r.columns.includes(r.chart))&&(r.sort===undefined||r.sort===''||r.columns.includes(r.sort))&&
      (r.descending===undefined||typeof r.descending==='boolean')&&typeof r.name==='string'&&r.name.trim().length>0&&r.name.length<=60&&typeof r.search==='string'&&r.search.length<=100&&
      (r.channel===''||channels.includes(r.channel))&&(r.status===''||(r.source==='Sales'&&statuses.includes(r.status)))&&
      periods.includes(r.period)&&(r.period==='Custom dates'?dateOK(r.from)&&dateOK(r.to)&&r.from<=r.to:r.from===''&&r.to==='')
  }
  function validate(rows=[]){
    return Array.isArray(rows)&&rows.length<=50&&rows.every(valid)&&new Set(rows.map(r=>r.name.trim().toLowerCase())).size===rows.length
  }
  function range(r,today){
    if(r.period===periods[0])return null
    const custom=r.period==='Custom dates'
    const end=Date.parse(custom?r.to:today)
    const start=custom?Date.parse(r.from):end-(Number(r.period.split(' ')[1])-1)*day
    if(!Number.isFinite(start+end)||start>end||start-(end-start+day)<Date.parse('0001-01-01'))return false
    return {from:iso(start),to:iso(end),previousFrom:iso(start-(end-start+day)),previousTo:iso(start-day)}
  }
  function salesTotal(rows){
    const closed=rows.filter(x=>x.eligible)
    const missing=closed.filter(x=>x.profit==null).length
    const sales=money.sum(rows,'sales')
    const profit=missing||!closed.length?null:money.sum(closed,'profit')
    const fees=!closed.length||closed.some(x=>x.fees==null)?null:money.sum(closed,'fees')
    return {'Sales INR':money.decimal(sales),Orders:new Set(rows.map(({r})=>JSON.stringify([r.Marketplace,r['Order ID']]))).size,
      'Delivered units':rows.reduce((total,{r})=>total+(r.Status==='Delivered'?Number(r.Quantity):0),0),
      'Profit INR':money.decimal(profit),'Margin %':sales&&profit!=null?money.decimal((profit*10000n+(profit<0n?-1n:1n)*(sales/2n))/sales):'',
      'Fees INR':money.decimal(fees),'Returned lines':rows.filter(x=>['Returned','RTO'].includes(x.r.Status)).length,
      'Cancelled lines':rows.filter(x=>x.r.Status==='Cancelled').length,'Order lines':rows.length,'Missing profit':missing}
  }
  function adTotal(rows){
    const t=ads.total(rows.map(x=>x.r))
    return {'Spend INR':money.decimal(t.Spend),'Attributed sales INR':money.decimal(t.Sales),Clicks:t.Clicks,Impressions:t.Impressions,'Ad orders':t.Orders,...ads.metrics(t)}
  }
  function run(data,r,today){
    const dates=range(r,today)
    if(dates===false)return null
    const sales=r.source==='Sales',aggregate=sales?salesTotal:adTotal
    const sku=p=>JSON.stringify([p.Marketplace,p.SKU.trim().toLowerCase()])
    const products=new Map(data[1].map(p=>[sku(p),p]))
    const rows=sales?money.report(data):(data.ads||[]).map(r=>({r}))
    const groups=new Map(),current=[],prior=[]
    const term=r.search.trim().toLowerCase()
    for(const item of rows){
      const x=item.r
      if(r.channel&&r.channel!==x.Marketplace||r.status&&x.Status!==r.status)continue
      const product=sales?products.get(sku(x)):null
      const campaign=x.Campaign+' · '+x['Campaign ID']+' · '+x.Marketplace
      if(term&&!(sales?[x['Order ID'],x.SKU,product?.Product,product?.Category].join(' '):campaign).toLowerCase().includes(term))continue
      if(dates&&(x.Date<dates.from||x.Date>dates.to)){
        if(x.Date>=dates.previousFrom&&x.Date<=dates.previousTo)prior.push(item)
        continue
      }
      current.push(item)
      const key=String(({Marketplace:x.Marketplace,Month:x.Date.slice(0,7),Day:x.Date,Status:x.Status,Category:product?.Category||'Uncategorized',SKU:x.SKU?.trim().toUpperCase(),Campaign:campaign})[r.group])
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(item)
    }
    const result=[...groups].map(([label,items])=>({label,values:aggregate(items)}))
    result.sort((a,b)=>a.label.localeCompare(b.label,'en',{numeric:true}))
    return {dates,rows:result,total:aggregate(current),previous:prior.length?aggregate(prior):null}
  }
  return {run,defaults,validate,sources,periods,statuses,channels}
})()
if(typeof module!=='undefined')module.exports=analytics

const reportBuilder=(()=>{
  let config=analytics.defaults(),chart='',offset=0,sort='',descending=true
  const canEdit=()=>!hosted||!cloud.viewer
  const presets=()=>analytics.validate(d.customReports)?d.customReports||[]:[]
  function select(label,key,values,all){
    return '<label>'+label+'<select aria-label="'+label+'" onchange="reportBuilder.change(\''+key+'\',this.value)">'+opt(values,config[key],all)+'</select></label>'
  }
  function change(key,value){
    if(key==='source')config={...analytics.defaults(value),channel:config.channel,period:config.period,from:config.from,to:config.to}
    else config[key]=value
    if(key==='period'){
      config.from=value==='Custom dates'?today():''
      config.to=config.from
    }
    reset()
  }
  function reset(){
    offset=0
    if(!config.columns.includes(chart))chart=config.columns[0]
    if(!config.columns.includes(sort)){sort='';descending=true}
    render()
  }
  function load(index){
    config=index===''?analytics.defaults():{...presets()[index]}
    chart=config.chart||config.columns[0];sort=config.sort||'';descending=config.descending??true
    reset()
  }
  function columns(){
    show('Choose metrics','<form id="metricPicker">'+analytics.sources[config.source].columns.map(c=>'<label class="flex"><input type="checkbox" style="width:auto" name="metric" value="'+c+'" '+(config.columns.includes(c)?'checked':'')+'>'+c+'</label>').join('')+'<p role="alert"></p><button class="primary">Apply metrics</button></form>')
    document.getElementById('metricPicker').onsubmit=e=>{
      e.preventDefault()
      const selected=new FormData(e.target).getAll('metric')
      if(!selected.length){e.target.querySelector('p').textContent='Select at least one metric.';return}
      config.columns=selected
      modal.close();reset()
    }
  }
  function saveView(){
    if(!canEdit())return
    show('Save custom report','<form id="saveAnalytics"><label>Report name<input name="title" maxlength="60" required value="'+E(config.name)+'"></label><p>Save these filters and metrics for this business. The report uses current records each time you open it.</p><p role="alert"></p><button class="primary">Save view</button></form>')
    document.getElementById('saveAnalytics').onsubmit=e=>{
      e.preventDefault()
      const name=e.target.elements.title.value.trim()
      const rows=presets().slice(),i=rows.findIndex(x=>x.name.toLowerCase()===name.toLowerCase())
      if(i>=0&&!confirm('Replace the saved report “'+rows[i].name+'”?'))return
      rows[i<0?rows.length:i]={...config,name,chart:chart||config.columns[0],sort,descending}
      if(!analytics.validate(rows)||!analytics.run(d,config,today())){
        e.target.querySelector('[role=alert]').textContent='Check the name and date range. Each business can save up to 50 reports.'
        return
      }
      config.name=name;d.customReports=rows;modal.close();save()
    }
  }
  function remove(){
    if(!canEdit()||!config.name||!confirm('Delete “'+config.name+'” for this business?'))return
    d.customReports=presets().filter(r=>r.name!==config.name)
    config.name='';save()
  }
  function pretty(key,v){
    if(v===''||v==null)return '—'
    if(key.endsWith(' INR'))return reportMoney(BigInt(String(v).replace('.','')))
    if(key.endsWith('%'))return v+'%'
    if(key==='ROAS')return v+'×'
    return Number(v).toLocaleString('en-IN')
  }
  function scaled(v){return BigInt(String(v).replace('.',''))}
  function delta(key,diff){
    if(diff===0n)return ' · Unchanged'
    const arrow=diff>0n?' ↑ ':' ↓ '
    const n=diff<0n?-diff:diff
    if(key.endsWith(' INR'))return arrow+reportMoney(n)
    if(key.endsWith('%'))return arrow+finance.decimal(n)+' pp'
    if(key==='ROAS')return arrow+finance.decimal(n)+'×'
    return arrow+n.toLocaleString('en-IN')
  }
  function ordered(rows){
    if(!sort)return rows
    return [...rows].sort((a,b)=>{
      const x=a.values[sort],y=b.values[sort]
      if(x===''||y==='')return Number(x==='')-Number(y==='')
      return (scaled(x)>scaled(y)?1:scaled(x)<scaled(y)?-1:0)*(descending?-1:1)
    })
  }
  function exportCSV(){
    const result=analytics.run(d,config,today())
    if(!result?.rows.length)return
    const keys=config.columns
    const rows=[[config.group,...keys],...ordered(result.rows).map(r=>[r.label,...keys.map(k=>r.values[k])]),['Total',...keys.map(k=>result.total[k])]]
    download('COMVAYU-'+config.source+'-'+config.group+'.csv',makeCSV(rows,keys.map((_,i)=>i+1)))
  }
  function bars(rows){
    const metric=config.columns.includes(chart)?chart:config.columns[0]
    const time=['Day','Month'].includes(config.group)
    const points=rows.filter(x=>x.values[metric]!=='')
    if(!time)points.sort((a,b)=>Number(b.values[metric])-Number(a.values[metric]))
    const shown=time?points.slice(-12):points.slice(0,12)
    const max=Math.max(0,...shown.map(x=>Math.abs(Number(x.values[metric]))))
    return '<article class="pad"><div class="row wrap"><h2>'+(time?'Trend':'Performance')+' by '+config.group.toLowerCase()+'</h2><select aria-label="Chart metric" onchange="reportBuilder.chart(this.value)">'+opt(config.columns,metric)+'</select></div>'+
      (points.length>12?'<p>Showing '+(time?'latest':'top')+' 12 groups with data.</p>':'')+
      (shown.map(x=>{
        const value=x.values[metric],width=max?100*Math.abs(Number(value))/max:0
        return '<div class="cvBar"><span>'+E(x.label)+'</span><div style="background:#f0f1fa;border-radius:6px"><div style="height:12px;border-radius:6px;width:'+width+'%;background:'+(Number(value)<0?'#c04457':'#6946ed')+'"></div></div><b>'+pretty(metric,value)+'</b></div>'
      }).join('')||'<p>There are no complete values for this metric.</p>')+'</article>'
  }
  function viewReport(){
    const r=config,source=analytics.sources[r.source],saved=presets(),i=saved.findIndex(x=>x.name===r.name)
    const title=r.name||'Custom report'
    const filters='<article class="pad"><div class="row wrap"><h2>'+E(title)+'</h2><div class="flex wrap"><select aria-label="Saved analytics" onchange="reportBuilder.load(this.value)"><option value="">New report</option>'+saved.map((v,j)=>'<option value="'+j+'" '+(j===i?'selected':'')+'>'+E(v.name)+'</option>').join('')+'</select>'+
      (canEdit()&&i>=0?button('Delete view','reportBuilder.remove()','link'):'')+button('Reset','reportBuilder.load(\'\')','link')+'</div></div>'+
      '<div class="cvFilters">'+select('Data source','source',Object.keys(analytics.sources))+select('Period','period',analytics.periods)+
      (r.period==='Custom dates'?['from','to'].map(k=>'<label>'+ (k==='from'?'Start date':'End date')+'<input type="date" value="'+E(r[k])+'" onchange="reportBuilder.change(\''+k+'\',this.value)"></label>').join(''):'')+
      select('Channel','channel',analytics.channels,'All marketplaces')+select('Group by','group',source.groups)+
      (r.source==='Sales'?select('Order status','status',analytics.statuses,'All statuses'):'')+
      '<label>Search<input type="search" maxlength="100" placeholder="'+(r.source==='Sales'?'Order, SKU or product':'Campaign name or ID')+'" value="'+E(r.search)+'" onchange="reportBuilder.change(\'search\',this.value)"></label></div>'+
      '<div class="flex wrap">'+button('Choose metrics · '+r.columns.length,'reportBuilder.columns()')+(canEdit()?button('Save report','reportBuilder.saveView()','primary'):'')+'</div></article>'
    const result=analytics.run(d,r,today())
    let html='<div class="cvAnalytics">'+filters
    if(!result?.rows.length)return html+'<article class="pad"><h2>'+(result?'No matching records':'Check your dates')+'</h2><p>'+(result?'Adjust your filters or add '+(r.source==='Sales'?'orders':'campaign data')+' to this business.':'Choose both dates, with the start on or before the end.')+'</p></article></div>'
    const {dates,total,previous,rows}=result
    const comparison=dates?dates.from+' – '+dates.to+' · Compared with '+dates.previousFrom+' – '+dates.previousTo+(previous?'':' (no records)'):'All dates · Choose a shorter period to compare with the preceding period.'
    html+='<p>'+comparison+'</p><div class="cvMetrics">'+r.columns.slice(0,4).map(k=>{
      let note=''
      if(previous){
        const diff=total[k]!==''&&previous[k]!==''?scaled(total[k])-scaled(previous[k]):null
        note='<small>Previous '+pretty(k,previous[k])+(diff===null?'':delta(k,diff))+'</small>'
      }
      return '<article class="pad"><span class="muted">'+k+'</span><strong>'+pretty(k,total[k])+'</strong>'+note+'</article>'
    }).join('')+'</div>'
    if(r.source==='Sales')html+='<p>Sales include delivered items only. Profit uses settled or estimated costs and fees before advertising. Orders with several SKUs can appear in more than one group.'+(total['Missing profit']?' <b>Profit unavailable for '+total['Missing profit']+' closed lines. Review missing costs or fees in Finances.</b>':'')+'</p>'
    else html+='<p>Sales are attributed by the advertising platform. Ratios use combined totals. A dash indicates a missing denominator.</p>'
    const cells=values=>r.columns.map(k=>'<td>'+pretty(k,values[k])+'</td>').join('')
    const start=offset<rows.length?offset:0
    return html+bars(rows)+'<article><div class="row wrap pad"><h2>Breakdown · '+rows.length+' groups</h2>'+button('Export CSV','reportBuilder.exportCSV()')+'</div><div class="scroll"><table><thead><tr><th>'+r.group+'</th>'+r.columns.map((k,j)=>'<th>'+button(k+(sort===k?(descending?' ↓':' ↑'):''),'reportBuilder.sort('+j+')','link')+'</th>').join('')+'</tr></thead><tbody>'+
      ordered(rows).slice(start,start+50).map(x=>'<tr><td>'+E(x.label)+'</td>'+cells(x.values)+'</tr>').join('')+
      '</tbody><tfoot><tr><th>All groups</th>'+cells(total)+'</tr></tfoot></table></div>'+
      (rows.length>50?'<div class="flex wrap pad">'+(start?button('Previous','reportBuilder.move('+(start-50)+')'):'')+(start+50<rows.length?button('Next','reportBuilder.move('+(start+50)+')'):'')+'</div>':'')+'</article></div>'
  }
  return {view:viewReport,change,load,columns,saveView,remove,exportCSV,chart(key){chart=key;render()},move(n){offset=n;render()},sort(i){const key=config.columns[i];descending=key===sort?!descending:true;sort=key;offset=0;render()}}
})()
