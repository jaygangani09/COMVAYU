const assert=require('node:assert/strict')
const script=require('node:fs').readFileSync('index.html','utf8').split('<script>')[1].split('</script>')[0]
const elements={}
const document={querySelector:k=>elements[k]??={value:'',querySelectorAll:()=>[],append(){},showModal(){},close(){}},createElement:()=>({})}
let saved,input
const localStorage={getItem:()=>saved,setItem:(k,v)=>saved=v}
class FormData extends Array{constructor(){super(...Object.entries(input))}}
eval(script+`
input={Product:'Cup <test>',SKU:'C',Marketplace:'Meesho',Price:'250',Cost:'100',Fees:'40',Category:'',Attributes:'',Title:'',Description:''}
const submit=()=>$('form').onsubmit({preventDefault(){}})
edit('Catalog');submit()
const p=JSON.parse(saved).Catalog[0]
assert.equal(score(p),20)
assert.equal(margin(p),'₹110.00')
assert.ok($('#results').innerHTML.includes('&lt;test&gt;'))
input={parent:p.id,Listing:'Peer',Price:'225'}
edit('Competitors');submit()
page='Competitors';render();assert.ok(rows[0].includes('₹-25.00'))
for(page of tabs)render()
$('#query').value='zz';render();assert.equal(rows.length,0)
`)
console.log('Dashboard smoke checks passed')
