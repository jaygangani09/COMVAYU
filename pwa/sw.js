'use strict'
const cacheName='comvayu-public-v1'
const assets=['/offline.html','/icon-180.png','/icon-192.png','/icon-512.png']
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll(assets)).then(()=>self.skipWaiting()))
})
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for(const key of await caches.keys())if(key.startsWith('comvayu-public-')&&key!==cacheName)await caches.delete(key)
    await self.clients.claim()
  })())
})
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url)
  if(request.method!=='GET'||url.origin!==self.location.origin)return
  if(assets.includes(url.pathname)&&!url.search){
    event.respondWith(caches.open(cacheName).then(async cache=>(await cache.match(request))||fetch(request)))
  }else if(request.mode==='navigate'&&['/','/index.html','/activate','/admin','/admin/','/super-admin','/super-admin/'].includes(url.pathname)){
    event.respondWith(fetch(request).catch(async()=> (await caches.open(cacheName)).match('/offline.html')))
  }
})
