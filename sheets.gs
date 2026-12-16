// COMVAYU for Google Sheets. Use a private spreadsheet with trusted editors only.
// Paste into Extensions > Apps Script, save, reload the sheet, then use COMVAYU.
function onOpen(){
  SpreadsheetApp.getUi().createMenu('COMVAYU')
    .addItem('Connect read-only key','connectComvayu')
    .addItem('Refresh products','refreshProducts')
    .addItem('Refresh inventory','refreshInventory')
    .addItem('Refresh orders','refreshOrders')
    .addItem('Disconnect','disconnectComvayu').addToUi()
}
function connectComvayu(){
  const ui=SpreadsheetApp.getUi()
  const result=ui.prompt('Paste a dedicated COMVAYU read-only key',ui.ButtonSet.OK_CANCEL)
  if(result.getSelectedButton()!==ui.Button.OK)return
  const key=result.getResponseText().trim()
  if(!/^cv_live_[a-f0-9]{64}$/.test(key))throw Error('Invalid key format.')
  PropertiesService.getUserProperties().setProperty('COMVAYU_KEY',key)
}
function disconnectComvayu(){
  PropertiesService.getUserProperties().deleteProperty('COMVAYU_KEY')
}
function refreshProducts(){refreshComvayu_('products',['id','sku','marketplace','product','category','price'])}
function refreshInventory(){refreshComvayu_('inventory',['id','sku','marketplace','onHand','reserved','available','minimum','status','updated'])}
function refreshOrders(){refreshComvayu_('orders',['orderId','sku','marketplace','date','quantity','unitPrice','status'])}
function refreshComvayu_(resource,columns){
  const props=PropertiesService.getUserProperties()
  const key=props.getProperty('COMVAYU_KEY')
  if(!key)throw Error('Use COMVAYU > Connect read-only key first.')
  const rows=[columns]
  let offset=0,version=''
  do{
    const url='https://comvayu-production.up.railway.app/api/v1/'+resource+'?limit=100&offset='+offset+(version?'&version='+encodeURIComponent(version):'')
    const response=UrlFetchApp.fetch(url,{headers:{Authorization:'Bearer '+key},followRedirects:false,muteHttpExceptions:true})
    if(response.getResponseCode()!==200)throw Error('COMVAYU returned '+response.getResponseCode()+'. Check permissions or retry later.')
    const page=JSON.parse(response.getContentText())
    version=page.version
    for(const item of page.items)rows.push(columns.map(k=>{
      const v=item[k]??''
      return typeof v==='string'&&/^\s*[=+@-]/.test(v)?"'"+v:v
    }))
    offset=page.nextOffset
    if(offset!==null)Utilities.sleep(550)
  }while(offset!==null)
  const book=SpreadsheetApp.getActiveSpreadsheet()
  const name='COMVAYU '+resource
  const idKey='COMVAYU_TAB_'+resource
  let sheet=book.getSheetByName(name)
  if(sheet&&String(sheet.getSheetId())!==props.getProperty(idKey))throw Error('Rename the existing '+name+' sheet first.')
  if(!sheet){
    sheet=book.insertSheet(name)
    props.setProperty(idKey,String(sheet.getSheetId()))
  }
  const old=sheet.getLastRow()
  if(sheet.getMaxRows()<rows.length)sheet.insertRowsAfter(sheet.getMaxRows(),rows.length-sheet.getMaxRows())
  sheet.getRange(1,1,rows.length,columns.length).setValues(rows)
  if(old>rows.length)sheet.getRange(rows.length+1,1,old-rows.length,columns.length).clearContent()
  sheet.setFrozenRows(1)
}
