const base=new URL('./',self.location.href).href
const key='record-wall-408e31269a93:'+base
const shell=['','index.html','style.css?v=408e31269a93','app.js?v=408e31269a93','discover.js','dates.js','192.png','512.png','app.webmanifest'].map(p=>base+p)
self.addEventListener('install',e=>e.waitUntil(caches.open(key).then(c=>c.addAll(shell)).then(()=>self.skipWaiting())))
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 for(const id of await caches.keys())if(id.startsWith('record-wall-')&&id.endsWith(':'+base)&&id!==key)await caches.delete(id)
 await self.clients.claim()
})()))
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url)
 const asset=shell.includes(u.href)?u.href:u.origin+u.pathname
 if(e.request.method!=='GET'||!shell.includes(asset))return
 if(asset!==u.href&&u.search&&(!u.searchParams.has('view')||[...u.searchParams.keys()].some(k=>k!=='view')))return
 e.respondWith(fetch(e.request).then(async r=>{
  if(r.ok&&!r.redirected)await (await caches.open(key)).put(asset,r.clone())
  return r
 }).catch(()=>caches.match(asset,{cacheName:key})))
})