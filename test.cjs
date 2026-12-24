const purchasing=require('./purchases.js')
const campaigns=require('./campaigns.js')
const finance=require('./finance.js')
const stockBalances=require('./inventory.js')
const assert=require('node:assert/strict')
const script=require('node:fs').readFileSync('index.html','utf8').split('<script>')[1].split('</script>')[0]
const side={classList:{remove(){}}},topbar={},view={},modal={close(){},showModal(){}},editor={},promptBox={},warn={}
const document={querySelector:()=>({addEventListener(){}}),getElementById:()=>({scrollIntoView(){}})}
const scrollTo=()=>{}
let input
class FormData extends Array{constructor(){super(...Object.entries(input))}}
function check(localStorage,test){eval(script+'\n'+test)}
check({},`
assert.ok(d.demo && d[1].length)
for(let i=0;i<8;i++){go(i);assert.ok(view.innerHTML.includes(names[i]));if(i!==5&&i)edit(i,0)}
runReport(0);assert.equal(page,5)
clearDataForTest()
function clearDataForTest(){d={1:[],2:[],3:[],4:[],6:[],7:[],history:[]};go(0)}
edit(1)
input={Product:'Cup <test>',SKU:'C',Marketplace:'Meesho',Price:'250',Cost:'100',Fees:'40',Category:'Kitchen'}
editor.onsubmit({preventDefault(){}})
assert.equal(value(d[1][0],'After costs',1),'₹110.00')
assert.ok(view.innerHTML.includes('&lt;test&gt;'))
edit(1);editor.onsubmit({preventDefault(){}});assert.equal(d[1].length,1)
promptFor(1);assert.ok(!promptBox.innerHTML.includes('Fees'))
assert.equal(JSON.parse(localStorage['comvayu.v2'])[1][0].SKU,'C')
`)
const old={Catalog:[{id:'1',Product:'Cup',Marketplace:'Amazon',SKU:'C',Price:'250'}],Competitors:[{Listing:'Peer',parent:'1',Price:'225'}],Keywords:[],Tasks:[{Action:'Edit',parent:'1',Status:'Open'}],'Image studio':[]}
check({'comvayu.v1':JSON.stringify(old)},`
assert.equal(value(d[2][0],'Gap vs yours',2),-25)
assert.equal(d[6][0].Task,'Edit')
assert.equal(ref(d[6][0]).Product,'Cup')
assert.ok(!d.demo)
for(let i=0;i<8;i++)go(i)
`)
console.log('All views, drafts, pricing, reports, storage and migration passed')

check({},`
const mapping=Object.fromEntries(orderColumns.map((k,i)=>[k,i]))
const line=orderColumns.map(k=>({'Order ID':'A,1',SKU:'X',Date:'2026-02-28',Quantity:'2','Unit price':'99',Status:'Delivered'})[k])
const preview=rows=>prepareImport(rows,'orders','Meesho',mapping)
assert.equal(csvRows('a,b\\n"X,Y",2')[1][0],'X,Y')
assert.equal(preview([orderColumns,line]).changes.length,1)
assert.equal(preview([orderColumns,line,line]).errors.length,1)
assert.equal(preview([orderColumns,line.map(v=>v==='2026-02-28'?'2026-02-30':v)]).errors.length,1)
assert.equal(preview([[...orderColumns,'Marketplace'],[...line,'Amazon']]).errors.length,1)
go(8)
`)

check({},`
const priceInput={Price:'350',Cost:'150',Fees:'40'}
d[2]=[100,150,180].map((Price,i)=>({Price,Seller:String(i),'Product reference':'p',Observed:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Kolkata'})}))
assert.ok(pricePlan(priceInput,'p').includes('Test price INR 190.00'))
assert.ok(pricePlan(priceInput,'other').includes('Test price INR 350.00'))
`)

check({},`
d[1]=[{id:'p',Product:'Cup',SKU:'001',Marketplace:'Amazon'},{id:'q',Product:'Cup',SKU:'001',Marketplace:'Meesho'}]
d.stock=[]
function record(type,units,product='p'){
 const m={id:'m'+d.stock.length,type,units,product,at:new Date().toISOString(),note:''}
 const result=stockBalances(d[1],[...d.stock,m]).get(product)
 d.stock.push(m)
 return result
}
assert.throws(()=>record('Receive',1))
assert.equal(record('Count',0).status,'Out of stock')
record('Receive',15)
record('Set threshold',4)
record('Reserve',11)
assert.equal(inventoryRows('','Restock').length,1)
assert.throws(()=>record('Count',10))
assert.throws(()=>record('Ship',5))
assert.equal(record('Release',4).available,8)
assert.equal(record('Ship reserved',7).onHand,8)
assert.equal(record('Damage',5).status,'Low stock')
assert.equal(record('Return',3).status,'In stock')
assert.equal(record('Ship',6).status,'Out of stock')
assert.equal(inventoryRows('','Not counted').length,1)
assert.equal(record('Count',10,'q').available,10)
market='Amazon'
assert.equal(inventoryRows()[0].available,0)
go(9)
assert.ok(view.innerHTML.includes('Update stock'))
assert.ok(stockAlert().includes('Review inventory'))
`)
console.log('Stock movement, reservation, listing isolation and threshold tests passed')

check({},`
const line={Marketplace:'Meesho',SKU:'a','Order ID':'01',Status:'Delivered',Quantity:'3','Unit price':'10.10',Date:'2026-01-01'}
d.orders=[line]
d[1]=[{Marketplace:'Meesho',SKU:'A',Cost:'6.10',Fees:'0.05',id:'p',Product:'Cup'}]
const read=()=>finance.report(d)[0]
assert.equal(read().profit,1185n)
assert.equal(reportMoney(-1n),'−₹0.01')
assert.equal(finance.decimal(finance.sum([read(),read()],'sales')),'60.60')
assert.equal(finance.decimal(finance.paise('99999999999999.99')),'99999999999999.99')
delete d[1][0].Cost
assert.equal(read().profit,null)
assert.equal(read().status,'Missing inputs')
const entry={key:finance.key(line),version:finance.version(line),date:'2026-01-14',ref:'S1',cost:'18.30',fees:'0.15',adjustment:'-0.25',paid:'29.90'}
d.settlements=[entry]
assert.ok(finance.validate(d.orders,d.settlements))
assert.ok(!finance.validate(d.orders,[entry,entry]))
for(const bad of [{date:'2026-02-30'},{fees:'-1'},{paid:'0.123'},{cost:'NaN'},{ref:' '}])assert.ok(!finance.validate(d.orders,[{...entry,...bad}]))
assert.equal(read().status,'Matched')
assert.equal(read().profit,1160n)
entry.paid='30'
assert.equal(read().difference,10n)
line.Status='Returned'
assert.equal(read().status,'Review changes')
assert.equal(read().paid,null)
Object.assign(entry,{version:finance.version(line),paid:'-2',fees:'2',cost:'0',adjustment:'0'})
assert.equal(read().profit,-200n)
assert.equal(read().status,'Matched')
go(10)
assert.ok(view.innerHTML.includes('Marketplace summary'))
line.Status='Pending'
assert.ok(!read().eligible)
`)
console.log('INR precision, missing cost, payout and return tests passed')
check({},`
const output=makeCSV([['-1.23','=SUM(A1)','-1.23']],[0])
assert.ok(output.startsWith('\\ufeff"-1.23"'))
assert.ok(output.includes("'=SUM(A1)"))
assert.ok(output.includes("'-1.23"))
`)

check({},`
const header=campaigns.fields
const row=['Amazon','X','Summer, sale','2026-01-01','1000','50','5','100.00','500','99']
const next=[...row]
next[3]='2026-01-02'
next.splice(4,6,'2000','100','0','200','0','')
const batch=campaigns.prepare([],csvRows(makeCSV([header,row,next])))
assert.equal(batch.added,2)
d.ads=batch.rows
assert.ok(campaigns.validate(d.ads))
const x=campaigns.total(d.ads)
assert.equal(x.over,1)
assert.equal(x.budgetDays,1)
assert.deepEqual(campaigns.metrics(x),{ROAS:'1.67','ACoS %':'60.00','CTR %':'5.00','CPC INR':'2.00','Conversion %':'3.33','Cost per order INR':'60.00'})
assert.ok(Object.values(campaigns.metrics(campaigns.total([]))).every(v=>v===''))
assert.equal(campaigns.metrics(campaigns.total([d.ads[1]]))['ACoS %'],'')
assert.equal(campaigns.metrics(campaigns.total([d.ads[1]])).ROAS,'0.00')
assert.throws(()=>campaigns.prepare([],[header,row,row]))
for(const bad of [{Clicks:'1001'},{Date:'2026-02-30'},{Orders:'1.2'},{Spend:'-1'},{Sales:'20.001'},{Campaign:'=formula'}])assert.ok(!campaigns.validate([{...d.ads[0],...bad}]))
assert.equal(campaigns.prepare(d.ads,[header,row]).unchanged,1)
const changed=row.slice(0,-1)
changed[7]='42'
const revised=campaigns.prepare(d.ads,[header.slice(0,-1),changed])
assert.equal(revised.updated,1)
assert.equal(revised.rows[0].Budget,'99')
market=''
go(11)
assert.ok(view.innerHTML.includes('1.67×'))
assert.ok(view.innerHTML.includes('Summer, sale'))
filter='Over budget'
assert.equal(adRows().length,1)
filter='Spend without sales'
assert.equal(adRows()[0].Date,'2026-01-02')
`)
console.log('Campaign reporting, CSV updates and budget tests passed')

check({},`
d[1]=[{id:'p1',Product:'Cup',SKU:'C1',Marketplace:'Meesho'},{id:'p2',Product:'Mug',SKU:'C2',Marketplace:'Amazon'}]
d.suppliers=[{id:'s',name:'Test vendor',contact:'',terms:'30 days'}]
const order={id:'a',number:'PO-1',supplier:'s',date:'2026-01-01',due:'2026-01-03',closed:false,lines:[{product:'p1',price:'10.50',units:4},{product:'p2',price:'20',units:2}]}
d.purchases=[order]
const first={purchase:'a',type:'Receive',units:2,product:'p1',delivery:'D1'}
d.stock=[first,{...first,product:'p2'}]
const state=()=>purchasing.read(d)[0]
assert.equal(state().status,'Partial')
assert.equal(state().received,4)
assert.equal(state().lines[0].rate,1050n)
assert.throws(()=>purchasing.read({...d,stock:[...d.stock,{...first,delivery:'d1'}]}))
assert.throws(()=>purchasing.read({...d,stock:[...d.stock,{...first,delivery:'D2',units:3}]}))
assert.throws(()=>purchasing.read({...d,purchases:[order,{...order,id:'b'}]}))
assert.throws(()=>purchasing.read({...d,suppliers:[]}))
assert.throws(()=>purchasing.read({...d,purchases:[{...order,due:'2025-01-01'}]}))
market=''
go(12,'Overdue')
assert.ok(view.innerHTML.includes('₹21.00'))
assert.ok(view.innerHTML.includes('₹61.00'))
order.closed=true
assert.equal(state().status,'Closed short')
assert.ok(!state().open)
assert.ok(!purchasing.preserved(d,{...d,stock:[...d.stock,{...first,delivery:'D2'}]}))
assert.ok(!purchasing.preserved(d,{...d,purchases:[{...order,closed:false}]}))
assert.equal(purchaseRows().length,0)
d.stock=[]
assert.equal(state().status,'Cancelled')
`)
console.log('Multi-line receipts, overdue orders, cancellations and stock protections passed')

check({},`
const asOf='2026-12-15',plan=()=>salesPlan(14,asOf),first=()=>plan().rows[0]
d={1:[{id:'p',SKU:'A',Marketplace:'Amazon',Product:'Box'},{id:'q',SKU:'A',Marketplace:'Meesho',Product:'Bag'}],2:[],3:[],4:[],6:[],7:[],history:[]}
const sale={Marketplace:'Amazon',SKU:'a',Status:'Delivered',Quantity:'10','Unit price':'25.50'}
d.orders=['2026-11-17','2026-12-01','2026-12-14','2026-12-15','2026-11-16'].map(Date=>({...sale,Date}))
d.orders.push({...sale,Date:'2026-12-04',Status:'Returned'},{...sale,Date:'2026-12-04',SKU:'unmatched'})
assert.equal(plan().unmatched.length,1)
assert.equal(first().units,30)
assert.equal(first().previous,10)
assert.equal(first().predicted,8)
assert.equal(first().actual,10)
assert.equal(first().error,2)
d.orders[2].Quantity='100'
assert.equal(first().predicted,8)
assert.equal(first().error,92)
d.orders[2].Quantity='10'
assert.equal(first().demand,15)
assert.equal(first().revenue,38250n)
assert.equal(first().action,'Count stock')
assert.equal(plan().rows[1].action,'More history')
assert.equal(salesPlan(7,asOf).rows[0].demand,8)
assert.equal(salesPlan(30,asOf).rows[0].demand,33)
const movement={id:'1',type:'Count',product:'p',units:6,note:'',at:new Date().toISOString()}
d.stock=[movement,{...movement,id:'2',type:'Reserve',units:2}]
assert.equal(first().need,11)
d.suppliers=[{id:'s',name:'Supply',contact:'',terms:''}]
const po={supplier:'s',id:'po',number:'PO1',date:'2026-12-01',due:'2026-12-27',closed:false,lines:[{product:'p',units:12,price:'10'}]}
d.purchases=[po]
assert.equal(first().action,'Check delivery')
po.due='2026-12-15'
assert.equal(first().action,'Covered')
d.stock.push({...movement,id:'3',purchase:'po',delivery:'D',type:'Receive',units:2})
assert.equal(first().incoming,10)
assert.equal(first().need,0)
for(const due of ['','2026-12-14','2026-12-29']){
 po.due=due
 assert.equal(first().excluded,10)
 assert.equal(first().need,9)
}
assert.equal(runDailyForecast(),false)
d.forecastAuto=true
assert.ok(storeForecastTasks(forecastTasks(plan().rows,14),true))
assert.equal(runDailyForecast(),false)
assert.equal(forecastTasks(plan().rows,14).length,0)
assert.equal(d[6].length,1)
d.orders=d.orders.slice(0,2)
assert.equal(first().demand,undefined)
market=''
go(13)
assert.ok(view.innerHTML.includes('Forecast coverage'))
`)
console.log('Forecast windows, sparse history, receipt timing and task deduplication passed')

const analytics=require('./analytics.js')
{
 const report={...analytics.defaults(),name:'January',period:'Custom dates',from:'2026-01-01',to:'2026-01-02',group:'SKU'}
 const order={Marketplace:'Meesho','Order ID':'Z',Date:'2026-01-01',SKU:'A',Quantity:'2','Unit price':'10.25',Status:'Delivered'}
 const product={SKU:'A',Product:'Cup',Category:'Kitchen',Marketplace:'Meesho',Cost:'6.20',Fees:'1.05'}
 const data={1:[product,{...product,SKU:'B'}],orders:[order,{...order,SKU:'B'},{...order,'Order ID':'Y',Date:'2025-12-31'}]}
 const result=analytics.run(data,report)
 assert.equal(result.rows.length,2)
 assert.equal(result.total.Orders,1)
 assert.equal(result.total['Sales INR'],'41.00')
 assert.equal(result.total['Delivered units'],4)
 assert.equal(result.total['Profit INR'],'12.00')
 assert.equal(result.total['Margin %'],'29.27')
 assert.equal(result.previous['Sales INR'],'20.50')
 assert.equal(result.dates.previousFrom,'2025-12-30')
 assert.equal(analytics.run(data,{...report,channel:'Amazon'}).rows.length,0)
 assert.equal(analytics.run(data,{...report,search:'cup'}).rows.length,2)
 assert.equal(analytics.run(data,{...report,period:'Last 7 days'},'2026-01-07').dates.from,'2026-01-01')
 assert.equal(analytics.run(data,{...report,to:'2025-12-01'}),null)
 assert.ok(analytics.validate([report]))
 assert.ok(!analytics.validate([report,report]))
 assert.ok(!analytics.validate([{...report,columns:['unknown']}]))
 assert.ok(!analytics.validate([{...report,to:'2026-02-30'}]))
 delete product.Fees
 assert.equal(analytics.run(data,report).total['Profit INR'],'')
 assert.equal(analytics.run(data,report).total['Missing profit'],1)
 const ad={Budget:'',Marketplace:'Meesho',Campaign:'Summer','Campaign ID':'C',Date:'2026-01-02',Impressions:'100',Clicks:'5',Orders:'1',Spend:'30',Sales:'60'}
 data.ads=[ad,{...ad,Date:'2026-01-01',Spend:'70',Sales:'0',Clicks:'0'}]
 const totals=analytics.run(data,analytics.defaults('Advertising')).total
 assert.equal(totals.ROAS,'0.60')
 assert.equal(totals['CTR %'],'2.50')
 assert.equal(totals['CPC INR'],'20.00')
 console.log('Custom reports, missing inputs, previous periods and grouped sales and ads passed')
}
{
 const crm=require('./crm.js')
 const r={Marketplace:'Amazon','Order ID':'123',SKU:'a',Status:'Delivered','Unit price':'9.99',Quantity:'2'}
 const data={orders:[r,{...r,SKU:'b'},{...r,Marketplace:'Other'},{...r,'Order ID':'456',Status:'Returned'}]}
 const links=data.orders.map(line=>({id:'A01',order:crm.key(line)}))
 data.crm=crm.merge(data,[],links)
 const {customers}=crm.analyze(data)
 assert.equal(customers.length,1)
 assert.equal(customers[0].orders.size,2)
 assert.equal(customers[0].value,5994n)
 assert.equal(crm.analyze({orders:data.orders}).customers.length,0)
 assert.throws(()=>crm.merge(data,[],[{...links[0],id:'B'}]))
 assert.throws(()=>crm.merge(data,data.crm.people))
 assert.throws(()=>crm.merge({},[{...data.crm.people[0],Phone:'invalid'}]))
 assert.equal(crm.validate({...data.crm,cases:[{id:'missing'}]}),false)
 console.log('CRM customer isolation, identity conflicts, repeat orders and lifetime totals passed')
}
