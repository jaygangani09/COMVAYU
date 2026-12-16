'use strict'
;(()=>{
  let promptEvent
  const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone
  function update(){
    document.querySelectorAll('[data-install]').forEach(button=>button.hidden=!!standalone())
  }
  addEventListener('beforeinstallprompt',event=>{
    event.preventDefault()
    promptEvent=event
    update()
  })
  addEventListener('appinstalled',()=>{
    promptEvent=null
    document.querySelectorAll('[data-install]').forEach(button=>button.hidden=true)
  })
  if('serviceWorker' in navigator&&isSecureContext){
    navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).catch(()=>console.warn('Offline page unavailable'))
  }
  function help(){
    const dialog=document.createElement('dialog')
    dialog.setAttribute('aria-label','Install COMVAYU')
    dialog.style.cssText='padding:24px;max-width:min(420px,90vw);border:1px solid #e6e7ef;border-radius:18px;color:#191d31;line-height:1.5'
    dialog.innerHTML='<strong>Install COMVAYU</strong><p>On iPhone or iPad, open this site in Safari, tap Share, then Add to Home Screen.</p><p>On Android or desktop, open your browser menu and select Install app or Add to Home screen if available.</p><p>Connect to the internet to access your business records.</p><button type="button">Close</button>'
    document.body.append(dialog)
    dialog.querySelector('button').onclick=()=>dialog.close()
    dialog.onclose=()=>dialog.remove()
    dialog.showModal()
  }
  document.addEventListener('click',async event=>{
    if(!event.target.closest('[data-install]'))return
    if(!promptEvent)return help()
    const pending=promptEvent
    promptEvent=null
    try{await pending.prompt();await pending.userChoice}catch{help()}
  })
  update()
  const banner=document.createElement('div')
  banner.setAttribute('role','status')
  banner.style.cssText='background:#fff2d9;color:#763e05;font:600 14px/1.5 system-ui;padding:10px 16px;text-align:center;position:sticky;top:0;z-index:3'
  banner.textContent='Offline · Reconnect before making changes. Keep this tab open if you have unsaved edits.'
  const main=document.querySelector('main')
  main.prepend(banner)
  const connection=()=>{banner.hidden=navigator.onLine}
  connection()
  addEventListener('online',connection)
  addEventListener('offline',connection)
})()
