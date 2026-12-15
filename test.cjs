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
