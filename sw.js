const base=new URL('./',self.location.href).href
const key='record-wall-v4:'+base
const shell=['','index.html','style.css','app.js','discover.js','dates.js','192.png','512.png','app.webmanifest'].map(p=>base+p)
self.addEventListener('install',e=>e.waitUntil(caches.open(key).then(c=>c.addAll(shell)).then(()=>self.skipWaiting())))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url)
 if(e.request.method!=='GET'||!shell.includes(u.origin+u.pathname))return
 if(u.search&&(!u.searchParams.has('view')||[...u.searchParams.keys()].some(k=>k!=='view')))return
 e.respondWith(fetch(e.request).then(async r=>{
  if(r.ok&&!r.redirected)await (await caches.open(key)).put(u.origin+u.pathname,r.clone())
  return r
 }).catch(()=>caches.match(u.origin+u.pathname)))
})