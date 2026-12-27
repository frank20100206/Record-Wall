export const scopes=[
 'user-read-private','playlist-read-private','user-read-playback-state',
 'user-modify-playback-state','user-read-currently-playing',
 'user-top-read','playlist-modify-private','user-library-read'
].join(' ')
// Spotify Web Playback SDK needs all three scopes on its own access token.
export const playerScopes='streaming user-read-email user-read-private'
export function checkPlayerGrant(data    ,renewing        ){
 const rights=new Set(String(data.scope??(renewing?playerScopes:'')).trim().split(/\s+/))
 const expected=playerScopes.split(' ')
 if(!data.access_token||rights.size!==expected.length||!expected.every(right=>rights.has(right))){
  throw Object.assign(problem(403,'播放器權限不符，請重新授權內建播放。'),{stage:'scope'})
 }
}
export function sameAccount(a    ,b    ){
 if(a?.account_id&&b?.account_id)return a.account_id===b.account_id
 return Boolean(a?.id&&a.id===b?.id)
}
                                                                     
                                                                                                                              
export function problem(status       ,message       ){
 return Object.assign(new Error(message),{status})
}
export function track(t    ){
 if(!t?.uri?.startsWith('spotify:track:')||!t.album||!t.external_urls?.spotify?.startsWith('https://open.spotify.com/'))return null
 return {uri:t.uri,track:t.name,title:t.album.name,artist:t.artists.map((a    )=>a.name).join(', '),
 year:t.album.release_date?.slice(0,4)||'—',image:t.album.images?.[0]?.url||'',url:t.external_urls.spotify}
}
export async function playlistSongs(api         ,id       ){
 const result=[],seen=new Set()
 for(let offset=0;result.length<44;offset+=50){
  const page=await api('playlists/'+id+'/items?limit=50&offset='+offset)
  for(const entry of page.items){
   const t=entry?.item??entry?.track
   const item=track(t)
   if(!item||t.is_local||t.is_playable===false||seen.has(t.uri))continue
   seen.add(t.uri);result.push(item)
   if(result.length===44)break
  }
  if(!page.next||!page.items.length)break
 }
 return result
}
export async function createSnapshot(s    ,api         ,body    ){
 const name=String(body.name??'').trim(),description=String(body.description??'')
 if(!name||name.length>100||description.length>300)throw problem(400,'請確認歌單名稱與描述。')
 const snapshot=s.snapshot
 if(!snapshot?.uris.length||snapshot.key!==body.key)throw problem(409,'清單已更新，請重新整理。')
 if(snapshot.busy)throw problem(409,'正在儲存這份歌單。')
 if(snapshot.url)return {url:snapshot.url}
 snapshot.busy=true
 try{
  if(!snapshot.playlist)snapshot.playlist=await api('me/playlists','POST',{name,description,public:false})
  await api('playlists/'+snapshot.playlist.id+'/items','POST',{uris:snapshot.uris})
  snapshot.url=snapshot.playlist.external_urls.spotify
  return {url:snapshot.url}
 }finally{snapshot.busy=false}
}

export function makeRequester(request             ,refresh                           ,wait                              ){
 let blockedUntil=0
 async function api(s        ,path       ,method='GET',body         )             {
  let retried=false
  for(;;){
   if(!s.tokens||s.closed)throw problem(401,'請重新登入 Spotify。')
   if(blockedUntil>Date.now())await wait(blockedUntil-Date.now())
   if(s.closed||!s.tokens)throw problem(401,'請重新登入 Spotify。')
   if(Date.now()+45000>=s.tokens.expires)await refresh(s)
   const current=s.tokens.access_token
   const res=await request('https://api.spotify.com/v1/'+path,{
    method, headers:{Authorization:'Bearer '+current,...(body?{'Content-Type':'application/json'}:{})},
    body:JSON.stringify(body),signal:AbortSignal.timeout(25000)
   })
   if(s.closed)throw problem(401,'已登出。')
   if(res.status===401){
    if(retried){delete s.tokens;throw problem(401,'授權已失效，請重新登入。')}
    if(current===s.tokens?.access_token)await refresh(s)
    retried=true;continue
   }
   if(res.status===429){
    const data=await res.json().catch(()=>({}))
    if([data.reason,data.error?.reason].includes('QUOTA_EXCEEDED'))throw problem(429,'Spotify 配額已用完，應用程式暫時無法使用。')
    const seconds=Number(res.headers.get('Retry-After')||5)
    blockedUntil=Date.now()+1000*(Number.isFinite(seconds)?Math.max(.1,seconds):5)
    continue
   }
   if(res.status===403)throw problem(403,'請確認 Premium、Personal 使用者名單和授權範圍，再登出重新登入。')
   if(res.status===404&&path.startsWith('me/player'))throw problem(404,'請先在手機或電腦開啟 Spotify，播放任一首歌以喚醒裝置。')
   if(!res.ok)throw problem(res.status,'Spotify 無法完成要求（'+res.status+'）。')
   if(res.status===204)return null
   const raw=await res.text()
   return raw?JSON.parse(raw):null
  }
 }
 return api
}

export async function dispatch(s,api,path,q,post,body){
 const send=value=>value
 if(post){
   if(path==='/api/create')return send(await createSnapshot(s,api,body))
   if(path==='/api/player'){
    const {action,uris=[],device='',value}=body
    if(typeof device!=='string'||!/^[a-zA-Z0-9_-]{0,160}$/.test(device))throw problem(400,'裝置格式錯誤。')
    if(device&&!s.audio?.tokens)throw problem(403,'請重新授權內建播放。')
    const suffix=device?'?device_id='+device:''
    if(action==='seek'||action==='volume'){
     if(!Number.isSafeInteger(value)||value<0||value>(action==='seek'?2147483647:100))throw problem(400,'無效的播放設定。')
     const param=action==='seek'?'position_ms':'volume_percent'
     await api('me/player/'+action+'?'+param+'='+value+(device?'&device_id='+device:''),'PUT')
     return send({})
    }
    if(!['previous','next','queue','play','pause'].includes(action)||!Array.isArray(uris)||uris.length>44||uris.some(u=>!/^spotify:track:[a-zA-Z0-9]+$/.test(u)))throw problem(400,'播放要求錯誤。')
    const command='me/player/'+action
    if(action==='queue')await api(command+'?uri='+encodeURIComponent(uris[0])+(device?'&device_id='+device:''),'POST')
    else await api(command+suffix,['previous','next'].includes(action)?'POST':'PUT',action==='play'&&uris.length?{uris}:undefined)
    return send({})
   }
  }else{
   if(path==='/api/search'){
    const term=(q.get('q')||'').trim()
    if(!term||term.length>250)throw problem(400,'請輸入 1 至 250 個字元。')
    const page=await api('search?'+new URLSearchParams({q:term,type:'track',limit:'10'}))
    return (page?.tracks?.items||[]).map(track).filter(Boolean)
   }
   if(path==='/api/queue'){
    const page=await api('me/player/queue')
    return {current:track(page?.currently_playing),items:(page?.queue||[]).map(track).filter(Boolean)}
   }
   if(path==='/api/profile'){
    const {id,images,display_name}=await api('me')
    return send({id,images,display_name})
   }
   if(path==='/api/player'){
    const state=await api('me/player')
    return send({is_playing:state?.is_playing,position:state?.progress_ms,duration:state?.item?.duration_ms,
     device:state?.device?.id,volume:state?.device?.volume_percent,item:track(state?.item)||{name:state?.item?.name,uri:state?.item?.uri}})
   }
   if(path==='/api/lists'){
    const lists=[]
    for(let offset=0;;offset+=50){
     const page=await api('me/playlists?limit=50&offset='+offset)
     for(const p of page.items)if(p?.id)lists.push({id:p.id,name:p.name,owner:{id:p.owner?.id},items:{total:p.items?.total??p.tracks?.total}})
     if(!page.next||!page.items.length)return send(lists)
    }
   }
   if(path==='/api/playlist-items'){
    const id=q.get('id'),offset=Number(q.get('offset')||0)
    if(!/^[a-zA-Z0-9]+$/.test(id||'')||!Number.isSafeInteger(offset)||offset<0)throw problem(400,'歌單或頁碼無效。')
    const page=await api('playlists/'+id+'/items?limit=50&offset='+offset)
    const items=page.items.flatMap(entry=>{
     const raw=entry?.item??entry?.track
     const song=track(raw)
     return song&&!raw.is_local&&raw.is_playable!==false?[song]:[]
    })
    return {items,next:page.next&&page.items.length?offset+page.items.length:null}
   }
   if(path==='/api/songs'&&/^[a-zA-Z0-9]+$/.test(q.get('id')||''))return send(await playlistSongs(api,q.get('id')))
   if(path==='/api/top'){
    const page=await api('me/top/tracks?time_range=short_term&limit=20')
    const items=page.items.map(track).filter(Boolean)
    s.snapshot={key:crypto.randomUUID(),uris:items.map(t=>t.uri)}
    return send({items,key:s.snapshot.key})
   }
   if(path==='/api/saved'){
    const offset=Number(q.get('offset'))
    if(!Number.isSafeInteger(offset)||offset<0)throw problem(400,'無效頁碼。')
    const page=await api('me/tracks?limit=50&offset='+offset)
    const items=page.items.flatMap(entry=>{
     const t=track(entry?.track)
     return t&&entry.added_at?[{...t,added_at:entry.added_at}]:[]
    })
    return send({items,next:page.next&&page.items.length?offset+page.items.length:null})
   }
  }
 throw problem(404,'找不到頁面。')
}

// GitHub Pages: Authorization Code with PKCE, no client secret.
const home=new URL('./',location.href).href
const prefix='record-wall:'+home
const key=prefix+':grants',pendingKey=prefix+':oauth'
const readGrants=()=>JSON.parse(sessionStorage.getItem(key)||'{}')
const grants=readGrants()
const mainGrant=grants.main||{},audioGrant=grants.audio||{}
const storeGrants=()=>sessionStorage.setItem(key,JSON.stringify({main:{tokens:mainGrant.tokens},audio:{tokens:audioGrant.tokens}}))
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('/','_').replaceAll('+','-').replaceAll('=','')
const randomString=()=>b64(crypto.getRandomValues(new Uint8Array(48)))
function routePath(){
 const view=new URL(location.href).searchParams.get('view')
 return ['top','saves'].includes(view)?'/'+view:'/'
}
function viewURL(path){return home+(path==='/'?'':'?view='+path.slice(1))}
function getID(){return localStorage.getItem(prefix+':id')||''}
function configure(){
 const id=prompt('請把這個 Redirect URI 加到 Spotify Dashboard，並在下方貼上 Client ID。請勿輸入 Client Secret。\n\n'+home,getID())
 if(id===null)return false
 if(!/^[0-9a-f]{32}$/i.test(id.trim()))throw Error('Client ID 應為 32 碼。')
 localStorage.setItem(prefix+':id',id.trim())
 return true
}
async function consent(audio){
 if((!getID()||!audio&&sessionStorage.getItem(pendingKey))&&!configure())return
 const state=randomString(),verifier=randomString()
 const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))))
 sessionStorage.setItem(pendingKey,JSON.stringify({state,verifier,audio,back:routePath(),time:Date.now()}))
 return 'https://accounts.spotify.com/authorize?'+new URLSearchParams({
  client_id:getID(),response_type:'code',state,redirect_uri:home,scope:audio?playerScopes:scopes,
  code_challenge_method:'S256',code_challenge:challenge,show_dialog:'true'
 })
}
async function exchange(grant,fields){
 const response=await fetch('https://accounts.spotify.com/api/token',{method:'POST',body:new URLSearchParams({client_id:getID(),...fields})})
 if(!response.ok||grant.closed){if(!fields.refresh_token&&grant===mainGrant)localStorage.removeItem(prefix+':id');delete grant.tokens;storeGrants();throw problem(401,'授權失效，請重新登入 Spotify。')}
 const data=await response.json()
 if(grant===audioGrant){
  try{checkPlayerGrant(data,!!fields.refresh_token)}
  catch(e){delete grant.tokens;storeGrants();throw e}
 }
 grant.tokens={access_token:data.access_token,refresh_token:data.refresh_token||grant.tokens?.refresh_token,expires:Date.now()+data.expires_in*1000,scope:grant===audioGrant?playerScopes:scopes}
 if(fields.refresh_token)storeGrants()
}
function renew(s){
 return s.refresh??=exchange(s,{grant_type:'refresh_token',refresh_token:s.tokens.refresh_token}).finally(()=>delete s.refresh)
}
const request=makeRequester(fetch,renew,ms=>new Promise(resolve=>setTimeout(resolve,ms)))
async function finishLogin(){
 const query=new URLSearchParams(location.search)
 if(!query.has('code')&&!query.has('error'))return
 const pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null')
 sessionStorage.removeItem(pendingKey)
 history.replaceState({},'',viewURL(pending?.back||'/'))
 if(query.has('error')&&!pending?.audio)localStorage.removeItem(prefix+':id')
 if(!pending||pending.state!==query.get('state')||Date.now()-pending.time>600000||!query.get('code')){
  message('未完成授權。請在原分頁重新登入。');return
 }
 const grant=pending.audio?audioGrant:mainGrant
 try{
  await exchange(grant,{grant_type:'authorization_code',code:query.get('code'),code_verifier:pending.verifier,redirect_uri:home})
  if(pending.audio){
   const [a,b]=await Promise.all([request(mainGrant,'me'),request(audioGrant,'me')])
   if(!sameAccount(a,b))throw Error('請使用主登入的同一帳號。')
  }else delete audioGrant.tokens
 }catch(e){delete grant.tokens;if(pending.audio)audioIssue(e.stage==='scope'?'scope':'profile');else message(e.message)}
 storeGrants()
}
async function call(route,body){
 if(route==='session'){
  if(audioGrant.tokens&&audioGrant.tokens.scope!==playerScopes){
   delete audioGrant.tokens;storeGrants();audioIssue('scope')
  }
  await finishLogin()
  return {active:!!mainGrant.tokens,embedded:!!mainGrant.tokens&&!!audioGrant.tokens}
 }
 if(route==='logout'){
  mainGrant.closed=true;audioGrant.closed=true
  sessionStorage.removeItem(key);sessionStorage.removeItem(pendingKey)
  return {}
 }
 if(route==='authorize-player')return {url:await consent(true)}
 if(route==='disable-player'){delete audioGrant.tokens;storeGrants();return {}}
 if(route==='player-token'){
  if(!audioGrant.tokens)throw Error('請重新授權播放。')
  if(audioGrant.tokens.expires<Date.now()+60000)await renew(audioGrant)
  return {token:audioGrant.tokens.access_token}
 }
 const url=new URL('/api/'+route,home)
 mainGrant.audio=audioGrant
 try{
  return await dispatch(mainGrant,(...params)=>request(mainGrant,...params),url.pathname,url.searchParams,!!body,body)
 }catch(e){
  if(e.status===401){logged=false;delete mainGrant.tokens;delete audioGrant.tokens;storeGrants()}
  if(e.status===429)quotaStopped=true
  throw e
 }
}
let logged=false,quotaStopped=false
const api={
 async callback(){
  if(sessionChecked)return
  const info=await call('session')
  logged=info.active;sessionChecked=true
  if(info.embedded)connectSpeaker().catch(fail)
 },
 active:()=>logged,
 async login(){const url=await consent(false);if(url)location.assign(url)},
 async logout(){disconnectSpeaker();await call('logout',{});location.replace(home)},
 profile:()=>call('profile'),playlists:()=>call('lists'),
 songs:async id=>(await call('songs?id='+encodeURIComponent(id))).map(s=>({...s,color:spineColor(s.uri)})),
 now:()=>({uri,playing}),sameDevice:()=>sameDevice(),state:()=>readPlayer(),command:sendCommand
}

const settings=document.createElement('button')
settings.id='roomSettings'
settings.textContent='⚙ Spotify'
settings.title='變更 Client ID 或查看回呼網址'
settings.onclick=()=>{
 try{
  const old=getID()
  if(configure()&&getID()!==old)api.logout()
 }catch(e){message(e.message)}
}
if(!mainGrant.tokens)document.body.append(settings)

const palette=['#1d3442','#db5c34','#ebc576','#436b60','#8eaac4','#e8decb','#a23b37','#323030','#e79792','#627277','#cf8f43','#454278','#c7c784','#302425','#f1e2c3','#af5f3a']
function spineColor(key       ){
 let h=17
 for(const c of key)h=(Math.imul(31,h)+c.charCodeAt(0))>>>0
 return palette[h%palette.length]
}
const titles=['High Tide','Figura','Midnight Radio','Marigold','Parallel Lines','Soft Landing','Red Shift','After Hours','Daybreak','Slow Motion','Palmera','Blue Note','Common Ground','Pale Fire','Sunday','Lowlands','Airwaves','Elsewhere','Panorama','Small Hours','Arcade','Frame by Frame','Between Us','Opal','Northbound','La Mer','Outside In','Cargo','Overtone','Aerial','Mirage','Still Life','Satellite','Afterglow','Night Ferry','Equinox','Rosewater','Field Notes','Horizon','Mono','Half Light','Orbit','Nightfall','Refractions']
const artists=['Isla Vale','Studio Uno','Alto Club','June Moss','Forma','The Coastals','Sora Lee','Nico West','Luna Park','Miles Lane','Vista Nova','Kit Grey']
function svgUri(content       ){
 return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">'+content+'</svg>')
}
const avatar=svgUri('<circle fill="#d8cab2" cx="150" cy="150" r="150"/><path fill="#30363b" d="M30 300Q40 193 150 193T270 300"/><circle cx="150" cy="124" r="64" fill="#f6ddbc"/><path fill="#30363b" d="M82 136Q59 29 156 37Q227 35 216 124L183 82Q180 109 82 136"/>')
function cover(i       ){
 const bg=palette[i%16],paper='#f7ecd2',dark='#1c2430',red='#ef532f'
 const ink=[0,3,6,7,9,11,13].includes(i%16)?paper:dark
 const repeat=(n       ,fn                   )=>Array.from({length:n},(_,k)=>fn(k)).join('')
 const circle=(x       ,y       ,r       ,c       )=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`
 const path=(d       ,c       )=>`<path d="${d}" fill="${c}"/>`
 let motif=''
 switch(i){
 case 0:motif=circle(174,143,85,'#fb833c')+repeat(17,k=>`<path d="M-20 ${153+k*10}q76 -48 166 0t175 -5" fill="#234352" stroke="${paper}" stroke-width="2"/>`);break
 case 1:motif=path('M0 300V148Q26 43 137 77L177 156L137 166Q153 229 95 206L145 300',paper)+path('M300 40Q166 44 178 145L145 199L183 201Q182 250 231 240V300H300',dark)+circle(112,132,7,dark)+circle(214,151,6,paper);break
 case 2:motif=circle(151,169,106,dark)+repeat(9,k=>`<ellipse cx="150" cy="168" rx="${18+k*9}" ry="93" stroke="#eab556" fill="none" transform="rotate(${k*16} 150 168)"/>`)+circle(150,168,19,red);break
 case 3:motif=repeat(13,k=>`<ellipse cx="150" cy="100" rx="24" ry="53" transform="rotate(${360*k/13} 150 168)" fill="#ffa530"/>`)+circle(150,168,39,'#6c3223');break
 case 4:motif=repeat(11,k=>`<path d="M${k*19-110} 320v-90q0 -140 144 -140H340" stroke="${[dark,paper,red][k%3]}" stroke-width="15" fill="none" transform="rotate(${k*2} 150 150)"/>`);break
 case 5:motif=circle(201,120,59,red)+path('M0 198L105 86L176 175L300 112V300H0','#7b9d99')+path('M0 193L105 86L64 165L88 148L26 245H0',paper)+path('M0 268L122 176L167 203L300 154V300H0','#19434a')+path('M0 265Q122 212 300 231V300H0','#296c83')+repeat(21,k=>`<path d="M${90+43*Math.sin(k*6.8)} ${233+k*3}h${k*4}" stroke="#ffbf6e" stroke-width="2"/>`);break
 case 6:motif=repeat(8,k=>circle(150,164,113-k*14,k%2?red:'#411921'))+path('M0 280L300 61V80L0 282',paper);break
 case 7:motif=circle(174,142,79,'#fec6a6')+repeat(10,k=>{const y=96+Math.abs(Math.sin(k*5))*122;return path('M'+k*32+' 300V'+y+'h33V300',dark)+repeat(5,j=>`<path stroke="#e6a26d" stroke-width="5" d="M${k*32+7} ${y+12+j*14}h8"/>`)});break
 case 8:motif=repeat(34,k=>`<path d="M150 211l-19 -318h24Z" transform="rotate(${k*360/34} 150 211)" fill="#f4c177"/>`)+circle(150,211,82,red)+path('M0 212H300V300H0','#802f44');break
 case 9:motif=repeat(18,k=>`<ellipse cx="${k*14+29}" cy="${172+Math.sin(k/3)*41}" rx="34" ry="63" fill="none" stroke="${paper}" stroke-width="3"/>`);break
 case 10:motif=circle(143,160,113,'#f9d793')+path('M145 100Q71 168 86 300H115Q93 203 145 100',dark)+repeat(9,k=>`<path d="M145 102Q171 22 260 83Q223 75 145 102" transform="rotate(${k*40} 145 102)" fill="#254640"/>`);break
 case 11:motif=repeat(4,k=>`<g transform="translate(${k*65-4},${(3-k)*21})"><path d="M16 196v-51a22 22 0 0 1 44 0v51Z" fill="#91bbe0"/>${circle(38,117,21,paper)}${circle(54,155,14,dark)}</g>`);break
 default:motif=repeat(6,k=>`<g transform="translate(${50+(k%3)*67} ${86+Math.floor(k/3)*67}) rotate(${90*((i*k+k)%4)} 33 33)">${path(['M0 0H66V66Z','M0 0A66 66 0 0 1 66 66H0Z','M0 0H66A33 33 0 0 1 0 0'][i%3],k%2?ink:palette[(i+7)%16])}</g>`)
 }
 return svgUri(`<defs><filter id="grain"><feTurbulence baseFrequency=".72" numOctaves="3" stitchTiles="stitch"/></filter></defs><rect width="300" height="300" fill="${bg}"/>${motif}<g fill="${ink}" font-family="Arial"><text x="15" y="38" font-weight="900" font-size="${Math.min(33,430/titles[i].length)}" letter-spacing="-1.4">${titles[i].toUpperCase()}</text><text x="17" y="54" font-size="9" letter-spacing="2">${artists[i%12].toUpperCase()}</text><text x="282" y="51" font-size="8" text-anchor="end">RW / ${i+1}</text></g><rect width="300" height="300" opacity=".19" filter="url(#grain)"/>`)
}
const demos       =titles.map((title,i)=>({title,artist:artists[i%12],track:title,year:String(1972+i*7%51),uri:'',image:cover(i),color:palette[i%16]}))

const $=(s       )=>document.querySelector             (s) 
const wall=$('#wall'),rack=$('#rack'),deck=$('#deck'),rail=$('#rail'),lists=$('#lists')                     

let records=demos,focusIndex=5,start=0,count=44,width=1025,rackX=180
let open=false,busy=false,changing=false,playing=false,uri='',demoIndex=-1,queue         =[],version=0
let timer       ,notice       ,latest='Demo · 僅提供無聲互動預覽'
function message(value       ){
 latest=value
 $('#status').textContent=value
 $('#status').hidden=false
 clearTimeout(notice)
 if(value.includes('喚醒裝置')){
  const enable=document.createElement('button');enable.textContent='使用內建播放';enable.onclick=()=>showPanel('output');$('#status').append(enable)
  const link=document.createElement('a')
  link.href='https://open.spotify.com/';link.target='_blank';link.rel='noopener';link.textContent='開啟 Spotify ↗'
  $('#status').append(link)
 }
 notice=window.setTimeout(()=>$('#status').hidden=true,5500)
}
function fail(e        ){
 message(e instanceof Error&&!(e instanceof TypeError)?e.message:'網路連線失敗，請稍後再試')
 if(!api.active()&&routePath()==='/'&&$("#login").textContent?.includes("Logout"))reset()
}
function clock(){
 const now=new Date()
 $('time').textContent=now.toTimeString().slice(0,5)
 $('#date').textContent=now.toLocaleString('en-GB',{weekday:'long',day:'numeric',month:'long'}).replace(',','')
}

function image(el            ,s     ){
 const img=el                    
 img.onerror=()=>{img.onerror=null;img.src=svgUri('<rect width="300" height="300" fill="'+s.color+'"/>')}
 img.src=s.image||svgUri('<rect width="300" height="300" fill="'+s.color+'"/>')
 img.alt=s.title
}
function layout(){
 const scale=Math.max(innerWidth/1600,innerHeight/893)
 const photo=document.querySelector                  ('.photo') ;
 wall.classList.toggle('furnished',photo.naturalWidth>0&&innerWidth/scale>=1400&&innerHeight/scale>=600)
 const x=Math.max(240,800-innerWidth/scale/2+8),right=Math.min(1265,800+innerWidth/scale/2-8)
 const top=Math.max(62,446.5-innerHeight/scale/2+8)
 width=right-x
 $('#scene').style.transform='translate(-50%,-50%) scale('+scale+')'
 Object.assign(wall.style,{left:x+'px',width:width+'px',top:'62px'})
 wall.style.setProperty('--cabY', Math.max(415,Math.min(643,384.5+innerHeight/scale/2-156))+'px')
 wall.style.setProperty('--top',top-62+'px')
 wall.classList.toggle('small',width<700);wall.classList.toggle('compact',width<1000);wall.classList.toggle('mid',width<850)
 wall.classList.toggle('tight',width<430)
 wall.classList.toggle('short',top>115)
 const left=Math.max(420,x),end=Math.min(1226,right)
 count=Math.min(records.length,Math.max(1,Math.floor((end-left+.9)/18.3)))
 rackX=(left+end-count*18.3+.9)/2-x
 rack.style.left=rackX+'px'
 const size=Math.min(1,(width-12)/450,(457-(top-62))/330)
 wall.style.setProperty('--size',String(Math.max(.27,size)))
 render()
}
function render(keep=false){
 if(!keep||focusIndex<start||focusIndex>=start+count)start=Math.max(0,Math.min(records.length-count,focusIndex-Math.floor(count/2)))
 const s=records[focusIndex]
 if(!s)return
 if(rack.dataset.key!==[start,count,version].join()){
  rack.dataset.key=[start,count,version].join()
  rack.replaceChildren()
  records.slice(start,start+count).forEach((r,k)=>{
   const i=k+start,button=document.createElement('button')
   const rgb=parseInt(r.color.slice(1),16)
   button.style.color=.299*(rgb>>16)+.587*((rgb>>8)&255)+.114*(rgb&255)>148?'#17181c':'#f6f3ec'
   button.style.backgroundColor=r.color
   button.style.height=101+(i*17%11)+'px'
   button.style.setProperty('--angle',((i*47%171)-85)/100+'deg')
   button.setAttribute('aria-label',r.title+' by '+r.artist)
   button.innerHTML='<b></b><small></small><i></i><span></span>'
   button.children[0].textContent=r.title;button.children[1].textContent=r.artist
   button.children[3].textContent=r.title+' · '+r.artist
   button.children[3].setAttribute('style','margin-left:'+Math.max(0,105-rackX-k*18.3,0)+'px')
   if(width-rackX-k*18.3<112)(button.children[3]               ).style.marginLeft=(width-rackX-k*18.3-112)+'px'
   button.onclick=()=>{
    if(!library)return pull(i)
    if(records===demos){goRoom('/');return}
    const row=document.querySelectorAll('#collection li')[i]               
    row?.scrollIntoView({block:'nearest'})
    row?.querySelector('button')?.focus({preventScroll:true})
    row?.querySelector('button')?.click()
   }
   rack.append(button)
  })
 }
 Array.from(rack.children).forEach((el,k)=>el.classList.toggle('lift',open&&k+start===focusIndex))
 if(library)return
 const from=Math.max(0,Math.min(records.length-12,focusIndex-5))
 const row=$('#covers')
 for(const el of Array.from(row.children))if(+el.id.slice(1)<from||+el.id.slice(1)>=from+12)el.remove()
 records.slice(from,from+12).forEach((r,k)=>{
  const i=from+k,d=i-focusIndex
  let b=document.getElementById('c'+i)
  if(!b){
   b=document.createElement('button');b.id='c'+i;b.innerHTML='<img draggable="false" alt="">'
   image(b.children[0]               ,r)
   b.setAttribute('aria-label',r.title+' by '+r.artist)
   b.onclick=()=>{if(!dragged)i===focusIndex?pull(i):select(i)}
   row.append(b)
  }
  b.style.transform='translateX('+(d*129+Math.sign(d)*22)+'px) scale('+(d?1:1.3)+')'
  b.tabIndex=d?-1:0
 })
 $('#caption').innerHTML='<b></b><div></div><small></small>'
 $('#caption b').textContent=s.artist;$('#caption div').textContent=s.title;$('#caption small').textContent=s.year
 if(s.url){
  const link=document.createElement('a')
  link.id='trackLink';link.href=s.url;link.rel='noopener';link.target='_blank';link.textContent='Open in Spotify ↗'
  $('#caption').append(link)
 }
 const source=rack.children[focusIndex-start]               
 const factor=Number(wall.style.getPropertyValue('--size'))
 const cx=width/2-(width<480?58:30)*factor
 const cy=Number.parseFloat(getComputedStyle(deck).top)+130
 deck.style.left=cx-130+'px'
 const h=source.offsetHeight
 deck.style.setProperty('--origin','translate('+(rackX+(focusIndex-start)*18.3+8.7-cx)+'px,'+(607-h/2-cy)+'px) scale('+(17.4/260)+','+(h/260)+')')
 deck.style.setProperty('--color',s.color)
 image($('#sleeve img'),s);image($('.now img'),s)
 $('#artist').textContent=s.artist;$('h1').textContent=s.title
 $('#grade').textContent=(s.uri?'SPOTIFY · TRACK · ':'GRADE · LP · ')+s.year
 $('.now b').textContent=s.title+' · '+s.artist;$('.now small').textContent=s.track
 if(s.url)$("#grade").setAttribute("href",s.url);else $("#grade").removeAttribute("href")
 sync()
}
function sync(){
 updateConsole()
 const active=playing&&(records===demos?demoIndex===focusIndex:uri===records[focusIndex]?.uri)
 wall.classList.toggle('playing',active)
 $('#play').setAttribute('aria-label',active?'暫停':'播放')
}
function select(i       ){
 focusIndex=(i+records.length)%records.length
 render(true)
}
function view(on        ){
 open=on;wall.classList.toggle('out',on);rail.inert=on
 for(const id of ['deck','player','info','tinyQueue'])$('#'+id).inert=!on
 $('#back').setAttribute('aria-pressed',String(!on));$('#open').setAttribute('aria-pressed',String(on))
 rack.querySelector('.lift')?.classList.remove('lift')
 if(on)rack.children[focusIndex-start]?.classList.add('lift')
}
function closeRecord(){
 clearBlind()
 clearTimeout(timer);view(false)
}
function pull(i       ){
 if(open&&i===focusIndex){closeRecord();return}
 const delay=open?740:0
 closeRecord()
 timer=window.setTimeout(()=>{
  select(i);void deck.offsetWidth
  view(true)
 },matchMedia('(prefers-reduced-motion: reduce)').matches?0:delay)
}
$('#open').onclick=()=>{if(!open)pull(focusIndex)}
$('#back').onclick=$('#sleeve').onclick=closeRecord
$('#bell').onclick=()=>message(latest)
let drag            =null,original=0,dragged=false,wheel=0,last=0
rail.onpointerdown=e=>{
 drag=e.clientX;original=focusIndex;dragged=false
 ;(e.target               ).setPointerCapture(e.pointerId)
}
rail.onpointermove=e=>{
 if(drag===null)return
 const dist=(drag-e.clientX)/($('#scene').getBoundingClientRect().width/1600)
 if(Math.abs(dist)>5)dragged=true
 const target=Math.max(0,Math.min(records.length-1,original+Math.round(dist/129)))
 if(target!==focusIndex)select(target)
}
rail.onpointerup=rail.onpointercancel=()=>{drag=null;setTimeout(()=>dragged=false,0)}
window.onwheel=e=>{
 if(open||library||e.target===lists||roomModal())return
 if(Date.now()-last>180)wheel=0
 last=Date.now();wheel+=(Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY)*(e.deltaMode?30:1)
 if(Math.abs(wheel)>=65){select(focusIndex+Math.sign(wheel));wheel=0}
}
window.onkeydown=e=>{
 if(requests.open)return
 if(e.key==='Escape'){
  if(roomModal()){dismiss();return}
  if(document.body.classList.contains('ambient')){desktopMode(false);return}
  return closeRecord()
 }
 if(roomModal()||library||['INPUT','TEXTAREA','SELECT'].includes((e.target               )?.tagName))return
 if(e.target===lists||e.altKey||e.ctrlKey||e.metaKey)return
 if(e.code==='Space'&&(e.target               )?.closest('#furniture,#collection,#tray,#turntableHit'))return
 if(e.code==='Space'){e.preventDefault();if(!e.repeat)control('toggle')}
 if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
  const next=focusIndex+(e.key==='ArrowLeft'?-1:1)
  if(open)pull((next+records.length)%records.length);else select(next)
 }
}
async function poll(follow=false){
 if(!api.active()||quotaStopped||changing||(document.hidden&&!miniWindow))return
 const v=version
 try{
  const state=await api.state()
  if(v!==version||busy&&!follow)return
  const lastUri=uri;uri=state?.item?.uri||'';playing=!!state?.is_playing
  const index=records.findIndex(r=>r.uri===uri)
  if(!library&&(follow||uri!==lastUri&&lastUri===records[focusIndex]?.uri)&&index>=0&&index!==focusIndex)select(index)
  if(follow&&index<0&&state?.item?.name)message('Spotify 正在播放 · '+state.item.name)
  sync()
 }catch(e){if(v===version)fail(e)}
}
async function control(action       ){
 if(busy||changing)return
 if(library)return transport(action)
 const song=records[focusIndex],v=version
 if(!open&&action==='toggle')pull(focusIndex)
 if(records===demos){if(api.active()){message('尚未載入 Spotify 歌單，目前是無聲 Demo。');return}
  if(action==='queue'){queue.push(focusIndex);message('Demo · 已加入待播清單');return}
  const positionBefore=elapsed()
  if(action==='toggle')playing=demoIndex!==focusIndex||!playing
  else{select(action==='next'&&queue.length?queue.shift() :focusIndex+(action==='next'?1:-1));playing=true}
  if(demoIndex!==focusIndex||elapsed()>=duration)stamp(0,210000);else{position=positionBefore;at=performance.now()}
  demoIndex=focusIndex;sync();if(playing)revealBlind();return
 }
 busy=true
 try{
  if(action==='toggle'){
   const same=uri===song.uri&&sameDevice()
   const pause=same&&playing
   await api.command(pause?'pause':'play',same?[]:[...records.slice(focusIndex),...records.slice(0,focusIndex)].map(r=>r.uri))
   uri=song.uri;playing=!pause;sync();if(!pause)revealBlind()
  }else{
   await api.command(action,[song.uri])
   if(action==='queue')message('已加入 Spotify 待播清單')
  }
 }catch(e){if(v===version)fail(e)}finally{busy=false}
}
for(const [id,action] of Object.entries({disc:'toggle',play:'toggle',prev:'previous',next:'next',queue:'queue',tinyQueue:'queue'}))$('#'+id).onclick=()=>control(action)
function replace(items       ){
 version++;closeRecord();records=items;wall.classList.toggle("real",items!==demos);$(".brand").hidden=items===demos;focusIndex=items===demos?5:0
 $('#covers').replaceChildren();layout()
}
function reset(){
 lists.hidden=true;$('#name').textContent='Guest';$('#login').textContent='⇥　Login with Spotify'
 ;($('#avatar')                    ).src=avatar
 playing=false;uri='';queue=[];demoIndex=-1;changing=false
 replace(demos)
}
async function loadList(){
 changing=true;lists.disabled=true
 try{
  const songs=await api.songs(lists.value)
  if(songs.length){cachedSongs=songs;cachedList=lists.value;if(!library)replace(songs);latest='已載入 '+lists.selectedOptions[0].text;$('#status').hidden=true}
  else {lists.value=cachedList;message('此歌單沒有可播放的曲目，請換一份歌單。唱片架保持原樣')}
 }catch(e){lists.value=cachedList;fail(e)}finally{changing=false;lists.disabled=false}
}
lists.onchange=loadList
$('#login').onclick=async()=>{
 if(api.active()){try{await api.logout()}catch(e){fail(e)};return}
 try{await api.login()}catch(e){fail(e)}
}
async function init(){
 reset();view(false);const shelf=location.hash==='#shelf'
 try{
  await api.callback()
  if(!api.active()){if(shelf)pull(focusIndex);return}
  $('#login').textContent='⇥　Logout'
  const me=await api.profile()
  $('#name').textContent=me.display_name||'Spotify'
  ;($('#avatar')                    ).src=me.images?.[0]?.url||avatar
  const choices=await api.playlists()
  lists.replaceChildren(...choices.map(p=>new Option(p.name,p.id)))
  if(!choices.length)return message('沒有可讀歌單，目前顯示 Demo')
  lists.hidden=true
  lists.value=(choices.find(p=>p.owner?.id===me.id&&p.items?.total!==0)||choices[0]).id
  if(!library)await loadList();if(shelf&&!library)pull(focusIndex);await poll()
 }catch(e){fail(e)}
}

let library=false
$('#scene').hidden=false
clock();setInterval(clock,15000);window.onresize=layout
let installPrompt    
const install=$('#install')
install.hidden=location.protocol==='file:'||matchMedia('(display-mode: standalone)').matches
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event})
window.addEventListener('appinstalled',()=>{install.hidden=true})
install.onclick=async()=>{
 if(!installPrompt){
  message('Chrome 選單 ⋮ → 投放、儲存及分享 → 將網頁安裝為應用程式。iPhone 請使用 Safari 分享選單加入主畫面。')
  return
 }
 const prompt=installPrompt;installPrompt=null
 await prompt.prompt()
}
if(location.protocol!=='file:'&&'serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{})





// One room and one Spotify Connect device survive all view changes.
let sessionChecked=false, cachedSongs            =null, cachedList='',savedIndex=5
let pane=new AbortController(), miniWindow            =null
let device='',target='',sdk    =null,connecting=false,attempt=0,embedded=false
let duration=0,position=0,at=performance.now(),volume=45,currentSong               
let change=0,blind=false,blindTimeout       ,light='auto',seeking=false
const shell=$('#scene')
wall.insertAdjacentHTML('beforeend',`
<section id="furniture" aria-label="客廳控制">
 <button id="tuner" title="盲抽唱片" aria-label="盲抽唱片"><i></i><b></b><em>BLIND PICK</em></button>
 <div id="centerBay">
 <button id="handle" aria-label="拉開歌單抽屜"><span>PLAYLISTS</span><i></i></button>
 <div id="amp">
  <button id="output" title="音響輸出與內建播放"><i></i><span>REMOTE</span></button>
  <button id="rew" aria-label="上一首">◀◀</button><button id="power" aria-label="播放或暫停">▶</button><button id="ff" aria-label="下一首">▶▶</button>
  <div id="readout"><b>RECORD WALL</b><span>00:00</span><input type="range" min="0" max="1000" value="0" aria-label="歌曲進度" id="seek"></div>
  <button id="dial" title="音量" aria-label="音量"><i></i></button>
 </div>
 </div>
 <div id="objects">
  <button id="deskLight" title="室內光線 · 自動、開、關" aria-label="切換檯燈"><i></i><em>LIGHT</em></button>
  <div><button id="mini" title="迷你播放器" aria-label="迷你播放器">▣ <em>MINI</em></button><button id="full" title="桌面模式" aria-label="桌面模式">⛶ <em>DESK</em></button></div>
 </div>
</section>
<div id="tray" hidden>
 <button id="shut" aria-label="關閉面板">×</button>
 <section id="drawer" hidden><h2>Playlists</h2><div id="crate"></div></section>
 <section id="sound" hidden><h2>Sound output</h2><p></p>
 <button id="enable"></button><button id="remote">使用遙控模式</button></section>
 <section id="gain" hidden><h2>Volume　<output>45%</output></h2><input aria-label="調整音量" type="range" min="0" max="100" value="45"></section>
</div>
<button id="blindCover" hidden><span>?</span>BLIND PICK<small>點一下播放並揭曉</small></button>
<button id="leave" hidden>↙　返回客廳</button>
`)
shell.insertAdjacentHTML('beforeend','<button id="turntableHit" aria-label="唱機 · 音訊輸出" data-tip="唱機 · 音訊輸出"></button>')
const spots={full:'座椅 · 沉浸模式',mini:'迷你播放器',handle:'打開歌單櫃',deskLight:'窗邊 · 切換光線',tuner:'黑盒 · 盲抽唱片'}
for(const [key,label] of Object.entries(spots)){
 const button=$('#'+key)
 button.dataset.tip=label
 button.setAttribute('aria-label',label)
 button.removeAttribute('title')
}
$('.photo').addEventListener('load',layout)
$('.photo').addEventListener('error',layout)
const seek=$('#seek')                    ,gain=$('#gain input')                    
const tray=$('#tray'),blank=$('#blindCover')
const fmt=(ms       )=>String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')
function stamp(ms       ,length       ){position=ms;duration=length;at=performance.now()}
function elapsed(){return Math.min(duration,position+(playing?performance.now()-at:0))}
function sameDevice(){return !embedded||!!device&&device===target}
let audioNote=''
function audioIssue(stage       ){
 const reasons                      ={
  state:'驗證已過期或被另一次登入取代。請在同一個視窗重新授權一次。',
  cancel:'已取消播放授權，可繼續使用遙控。',
  code:'Spotify 沒有回傳授權碼，請檢查回呼網址。',
  token:'無法交換播放權杖。請確認回呼網址與 Spotify App 設定。',
  scope:'播放權限不完整或與預期不符。請重新授權播放器。',
  main:'無法驗證主帳號，請登出後重新登入。',
  profile:'無法讀取播放帳號資料。請確認此帳號可使用該 Spotify App。',
  account:'兩次授權的帳號不同。請用與主登入相同的 Spotify 帳號。',
  limit:'Spotify 暫時限制請求，請稍後重試。',
  network:'連線失敗，請檢查網路後再試。',
  sdk:'播放器拒絕此權杖，請重新授權並同意播放器要求的權限。',
  premium:'內建播放需要 Spotify Premium。',
  drm:'無法啟動播放器，請確認瀏覽器允許受保護內容。',
  refresh:'播放權杖更新失敗，請重新授權內建播放。'
 }
 const code=Object.hasOwn(reasons,stage)?stage:'audio'
 audioNote='['+code+'] '+(reasons[code]||'請重新授權內建播放。')
 outputLabel()
 message(audioNote)
}
function outputLabel(){
 $('#output span').textContent=connecting?'WAIT':device?'LOCAL':embedded?'RETRY':'REMOTE'
 $('#output').classList.toggle('lit',!!device)
 $('#enable').textContent=!api.active()?'登入 Spotify':device?'內建播放已就緒':connecting?'連線中…':embedded?'重新連接':'另外授權內建播放'
 ;($('#enable')                     ).disabled=!!device||connecting
 $('#remote').hidden=!embedded
 $('#sound p').textContent=device?'這個視窗是 Spotify 播放裝置。點一首歌即可在這裡出聲。':connecting?'正在連接 Spotify…':'Premium 可直接播放。Spotify 播放器另需串流、電子郵件和私人帳號資料權限，不含歌單或收藏權限。'
 let note=$('#sound .audioNote')
 if(!note){note=document.createElement('p');note.className='audioNote';$('#sound p').after(note)}
 note.hidden=!audioNote;note.textContent=audioNote
}
function disconnectSpeaker(){
 ++attempt;device='';connecting=false
 try{sdk?.disconnect()}catch{}
 sdk=null
 outputLabel()
}
let sdkReady                        
function loadSDK(){
 if((window       ).Spotify?.Player)return Promise.resolve()
 if(!sdkReady)sdkReady=new Promise      ((resolve,reject)=>{
  const tag=document.createElement('script')
  const timeout=window.setTimeout(failed,15000)
  function failed(){clearTimeout(timeout);tag.remove();sdkReady=undefined;reject(Error('無法載入 Spotify 播放器，請檢查連線或切回遙控。'))}
  ;(window       ).onSpotifyWebPlaybackSDKReady=()=>{clearTimeout(timeout);resolve()}
  tag.onerror=failed;tag.src='https://sdk.scdn.co/spotify-player.js'
  document.head.append(tag)
 })
 return sdkReady
}
async function connectSpeaker(){
 if(connecting||device)return
 audioNote='';embedded=true;connecting=true;outputLabel()
 const id=++attempt
 try{
  await loadSDK()
  if(id!==attempt)return
  const player=new (window       ).Spotify.Player({
   name:'Record Wall',volume:volume/100,
   getOAuthToken:async(cb                 )=>{
    try{
     const grant=await call('player-token',{})
     if(id===attempt)cb(grant.token)
    }catch{if(attempt===id){embedded=false;disconnectSpeaker();audioIssue('refresh')}}
   }
  })
  sdk=player
  function stop(reason       ){
   if(id!==attempt)return
   disconnectSpeaker();message(reason)
  }
  player.addListener('ready',({device_id}    )=>{
   if(id!==attempt)return
   device=device_id;connecting=false;outputLabel()
   message('內建播放已就緒，點一張唱片開始。')
  })
  player.addListener('not_ready',()=>stop('內建播放器離線，請點音響重新連接。'))
  for(const [event,stage] of Object.entries({account_error:'premium',authentication_error:'sdk',initialization_error:'drm'})){
   player.addListener(event,()=>{
    if(id!==attempt)return
    if(stage==='sdk')embedded=false
    disconnectSpeaker();audioIssue(stage)
   })
  }
  player.addListener('autoplay_failed',()=>message('瀏覽器已暫停自動播放，請再按一次播放。'))
  player.addListener('playback_error',()=>message('此曲暫時無法播放，請試另一首。'))
  player.addListener('player_state_changed',(state    )=>{
   if(!state||attempt!==id||seeking)return
   const t=state.track_window?.current_track
   if(!t?.uri)return
   const follow=!library&&!blind&&records[focusIndex]?.uri===uri
   const index=records.findIndex(r=>r.uri===t.uri)
   target=device;uri=t.uri;playing=!state.paused
   if(follow&&index>=0&&index!==focusIndex)select(index)
   stamp(state.position,state.duration)
   currentSong=records.find(s=>s.uri===uri)||(currentSong?.uri===uri?currentSong:{
    track:t.name,artist:t.artists?.map((a    )=>a.name).join(', '),uri,
    title:t.album?.name||'',image:t.album?.images?.[0]?.url||'',year:'',color:spineColor(uri),
    url:t.id?'https://open.spotify.com/track/'+t.id:''
   })
   sync()
  })
  setTimeout(()=>{if(connecting&&attempt===id)stop('連接逾時，請點音響重試。')},20000)
  if(!await player.connect())stop('無法連接內建播放器。')
 }catch(e){if(id===attempt)disconnectSpeaker();throw e}
}
async function readPlayer(){
 const rev=change
 const state=await call('player')
 if(rev!==change||seeking)return {item:{uri},is_playing:playing}
 target=state.device||''
 if(embedded&&target!==device){
  if(device&&uri&&playing)return {item:{uri},is_playing:playing}
  stamp(0,0);currentSong=undefined;return {item:{uri:''},is_playing:false}
 }
 stamp(state.position||0,state.duration||0)
 currentSong=state.item?.uri?state.item:undefined
 if(!embedded&&typeof state.volume==='number')volume=state.volume
 return state
}
async function sendCommand(action       ,uris         =[],value        ){
 if(embedded&&!device)throw Error(connecting?'內建播放器連線中，請稍候。':'請點音響重新連接，或切換至遙控模式。')
 ++change
 if(device&&action==='play')sdk?.activateElement?.().catch(()=>{})
 if(device&&action==='volume')await sdk.setVolume(value /100)
 else await call('player',{action,uris,device,value})
 ++change
 if(action==='volume')volume=value 
 if(action==='seek')stamp(value ,duration)
 if(action==='play'||action==='pause'){
  target=device
  if(uris.length){
   uri=uris[0];currentSong=records.find(s=>s.uri===uri)
   stamp(0,0)
  }else stamp(elapsed(),duration)
  playing=action==='play'
 }
 sync()
 if(!['volume','queue'].includes(action))setTimeout(()=>poll(action==='previous'||action==='next'),950)
}
function updateConsole(){
 const song=api.active()?currentSong||records.find(s=>s.uri===uri):demos[demoIndex]
 const label=blind?'BLIND PICK':song?.track||'RECORD WALL'
 $('#readout b').textContent=label
 $('#power').textContent=playing?'Ⅱ':'▶'
 $('#dial i').style.transform='rotate('+(-135+volume*2.7)+'deg)'
 if(document.activeElement!==gain)gain.value=String(volume)
 $('#gain output').textContent=gain.value+'%'
 window.dispatchEvent(new Event('roomstate'))
 refreshMini(label)
 tick()
}
function tick(){
 vinylTime()
 const ms=elapsed(),fraction=duration?ms/duration:0
 if(!seeking)seek.value=String(Math.round(fraction*1000))
 seek.disabled=!duration
 $('#readout span').textContent=fmt(seeking?Number(seek.value)*duration/1000:ms)
 wall.style.setProperty('--arm-angle',(27+fraction*28)+'deg')
 if(!api.active()&&duration&&playing&&ms>=duration){
  if(queue.length){demoIndex=queue.shift() ;stamp(0,210000);if(!library)select(demoIndex)}
  else playing=false
  sync()
 }
}
async function transport(action       ){
 if(!api.active()){
  if(library){message('請先登入 Spotify。');return}
  if(action==='toggle'&&demoIndex>=0){stamp(elapsed(),duration);playing=!playing;sync();return}
  return control(action)
 }
 try{
  if(action==='toggle'&&(!uri||!sameDevice())){
   if(library){$('#collection .song')?.click();return}
   return await control('toggle')
  }
  await sendCommand(action==='toggle'?(playing?'pause':'play'):action)
 }catch(e){fail(e)}
}
seek.oninput=()=>{seeking=true;tick()}
seek.onchange=async()=>{
 const ms=Math.min(duration-1,Math.round(duration*Number(seek.value)/1000))
 try{if(api.active())await sendCommand('seek',[],ms);else stamp(ms,duration)}
 catch(e){fail(e)}finally{seeking=false;tick()}
}
gain.oninput=()=>{$('#gain output').textContent=gain.value+'%'}
gain.onchange=async()=>{
 try{if(api.active())await sendCommand('volume',[],Number(gain.value));else{volume=Number(gain.value);updateConsole()}}
 catch(e){gain.value=String(volume);updateConsole();fail(e)}
}
$('#rew').onclick=()=>transport('previous')
$('#power').onclick=()=>blind?control('toggle'):transport('toggle')
$('#ff').onclick=()=>transport('next')
$('#output').onclick=()=>showPanel('output')
$('#dial').onclick=()=>showPanel('gain')
$('#enable').onclick=async()=>{
 try{
  if(!api.active())return api.login()
  if(embedded)return await connectSpeaker()
  const {url}=await call('authorize-player',{back:routePath()})
  if(url)location.assign(url)
 }catch(e){fail(e)}
}
$('#remote').onclick=async()=>{
 try{
  await call('disable-player',{})
  embedded=false;disconnectSpeaker();dismiss();await poll()
  message('已切換至遙控，請在 Spotify 選擇作用中裝置。')
 }catch(e){fail(e)}
}
function roomModal(){return !tray.hidden}
function dismiss(){tray.hidden=true;wall.classList.remove('drawerOpen');$('#handle').setAttribute('aria-expanded','false')}
function showPanel(mode       ){
 const id=mode==='output'?'sound':mode
 if(!tray.hidden&&!$('#'+id).hidden)return dismiss()
 for(const el of tray.querySelectorAll('section'))el.hidden=el.id!==id
 $('#handle').setAttribute('aria-expanded',String(mode==='drawer'))
 tray.hidden=false;wall.classList.toggle('drawerOpen',mode==='drawer');outputLabel()
 if(mode==='drawer'){
  const crate=$('#crate');crate.replaceChildren()
  const options=Array.from(lists.options)
  if(!options.length&&!api.active()){
   const preview=document.createElement('button')
   preview.textContent='瀏覽展示唱片';preview.onclick=()=>browsePlaylist();crate.append(preview)
  }
  if(!options.length){
   const login=document.createElement('button')
   login.textContent=api.active()?'沒有可讀歌單':'登入 Spotify 載入歌單'
   login.onclick=()=>{if(!api.active())$('#login').click()}
   crate.append(login)
  }
  options.forEach((p,i)=>{
   const b=document.createElement('button')
   b.style.setProperty('--edge',spineColor(p.value))
   b.textContent=(p.value===cachedList?'●　':String(i+1).padStart(2,'0')+'　')+p.text
   const row=document.createElement('div')
   const shelf=document.createElement('button')
   shelf.textContent='上架';shelf.setAttribute('aria-label','在唱片牆展示 '+p.text)
   b.onclick=()=>browsePlaylist(p.value)
   shelf.onclick=async()=>{
    if(changing)return
    dismiss()
    lists.value=p.value
    if(library)await goRoom('/',true,false)
    await loadList()
   }
   row.append(b,shelf);crate.append(row)
  })
 }
}
$('#handle').onclick=()=>showPanel('drawer')
$('#shut').onclick=dismiss
document.addEventListener('pointerdown',e=>{if(!(e.target           ).closest('#tray,#furniture,#turntableHit'))dismiss()})
function clearBlind(){
 blind=false;clearTimeout(blindTimeout);blank.hidden=true;wall.classList.remove('mystery')
}
function revealBlind(){
 if(!blind)return
 blindTimeout=window.setTimeout(()=>{clearBlind();updateConsole()},700)
}
$('#tuner').onclick=async()=>{
 dismiss()
 const pick=records
 if(api.active()&&pick===demos)return message('請先從抽屜選一份歌單。')
 if(library){await goRoom('/',true,false);replace(pick)}
 closeRecord()
 const index=pick.length>1?(focusIndex+1+Math.floor(Math.random()*(pick.length-1)))%pick.length:0
 blind=true;wall.classList.add('mystery');blank.hidden=false
 select(index);view(true);updateConsole()
}
blank.onclick=()=>{if((api.active()?records[focusIndex].uri===uri:demoIndex===focusIndex)&&playing)revealBlind();else control('toggle')}
function applyLight(){
 const hour=new Date().getHours()
 const night=light==='on'||light==='auto'&&(hour>=18||hour<6)
 shell.classList.toggle('night',night)
 shell.classList.toggle('dusk',light==='auto'&&(hour===17||hour===6))
 $('#deskLight em').textContent=light==='auto'?'AUTO':night?'ON':'OFF'
 $('#deskLight').setAttribute('aria-pressed',String(night))
}
function lamp(){
 light=light==='auto'?(shell.classList.contains('night')?'off':'on'):light===(new Date().getHours()>=18||new Date().getHours()<6?'off':'on')?(light==='on'?'off':'on'):'auto'
 try{localStorage.setItem('roomLight',light)}catch{}
 applyLight();message(light==='auto'?'室內光線 · 跟隨本機時間':light==='on'?'室內光線 · 暖光':'室內光線 · 日光')
}
try{light=localStorage.getItem('roomLight')||'auto'}catch{}
$('#turntableHit').onclick=()=>showPanel('output')
$('#deskLight').onclick=lamp
applyLight();setInterval(applyLight,60000)
let miniBox                 =null
function refreshMini(label       ){
 if(!miniBox)return
 miniBox.querySelector('b') .textContent=label
 miniBox.querySelector('.miniPlay') .textContent=playing?'Ⅱ':'▶'
}
async function mini(){
 if(miniBox){miniWindow?.close();miniBox?.remove();miniBox=null;miniWindow=null;return}
 const pip=(window       ).documentPictureInPicture
 if(pip){
  try{miniWindow=await pip.requestWindow({width:365,height:147})}catch{}
 }
 const doc=miniWindow?.document||document
 const box=doc.createElement('section')
 miniBox=box;box.id='little'
 box.innerHTML='<style>#little{box-sizing:border-box;display:grid;grid-template-columns:74px 1fr;align-items:center;gap:15px;padding:19px;background:#262421;color:#fff8e6;font:14px Arial;border:2px solid #948366;border-radius:12px;box-shadow:0 14px 40px #0004}#little i{display:block;width:72px;height:72px;background:radial-gradient(circle,#17181c 3%,#ed8651 4% 28%,transparent 29%),repeating-radial-gradient(#111 0 1px,#282829 2px 3px);border-radius:50%}#little div{min-width:0}#little b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin:5px 0}#little button{padding:7px;color:inherit;font:15px Arial;background:none;border:0;cursor:pointer}#little .miniPlay{width:36px}#little .miniClose{float:right}</style><i></i><div><b></b><button title="上一首">◀◀</button><button title="播放或暫停" class="miniPlay"></button><button title="下一首">▶▶</button><button title="關閉" class="miniClose">×</button></div>'
 doc.body.append(box)
 const buttons=box.querySelectorAll('button')
 ;['previous','toggle','next'].forEach((a,i)=>buttons[i].onclick=()=>transport(a))
 buttons[3].onclick=mini
 if(miniWindow){
  doc.body.style.cssText='margin:0;background:#262421'
  box.style.minHeight='100vh'
  miniWindow.addEventListener('pagehide',()=>{if(miniBox===box){miniBox=null;miniWindow=null}},{once:true})
 }else{
  message('迷你播放器已在客廳內開啟，可拖曳黑膠移動。')
  const handle=box.querySelector('i') 
  handle.onpointerdown=e=>{
   handle.setPointerCapture(e.pointerId)
   const dx=e.clientX-box.offsetLeft,dy=e.clientY-box.offsetTop
   handle.onpointermove=p=>{
    box.style.left=Math.max(0,Math.min(innerWidth-box.offsetWidth,p.clientX-dx))+'px'
    box.style.top=Math.max(0,Math.min(innerHeight-box.offsetHeight,p.clientY-dy))+'px'
   }
   handle.onlostpointercapture=()=>handle.onpointermove=null
  }
 }
 updateConsole()
}
$('#mini').onclick=mini
function desktopMode(on        ){
 dismiss()
 document.body.classList.toggle('ambient',on)
 $('#leave').hidden=!on
 if(on){
  document.documentElement.requestFullscreen?.().catch(()=>message('已啟用桌面模式，按 Esc 返回。'))
  if(library)goRoom('/')
 }else if(document.fullscreenElement)document.exitFullscreen().catch(()=>{})
}
$('#full').onclick=()=>desktopMode(!document.body.classList.contains('ambient'))
$('#leave').onclick=()=>desktopMode(false)
document.addEventListener('fullscreenchange',()=>{
 if(!document.fullscreenElement)desktopMode(false)
})
async function goRoom(path       ,push=true,load=true){
 if(!['/','/top','/saves'].includes(path))return
 const prevLibrary=library
 if(!prevLibrary)savedIndex=focusIndex
 pane.abort();pane=new AbortController()
 const signal=pane.signal
 if(push&&routePath()!==path)history.pushState({},'',viewURL(path))
 dismiss();closeRecord()
 if(document.body.classList.contains('ambient')&&path!=='/')desktopMode(false)
 library=path!=='/'
 wall.classList.toggle('library',library)
 rack.inert=false
 const panel=document.createElement('div')
 panel.id='collection';panel.hidden=!library
 $('#collection').replaceWith(panel)
 for(const a of document.querySelectorAll('nav a')){
  if(a.dataset.view===path)a.setAttribute('aria-current','page')
  else a.removeAttribute('aria-current')
 }
 if(!library){
  document.title='Record Wall × Spotify'
  if(prevLibrary){
   replace(cachedSongs||demos)
   if(!cachedSongs&&lists.value&&load)await loadList()
   if(!signal.aborted)select(Math.min(savedIndex,records.length-1))
  }
  view(false);return
 }
 replace(demos);$('#back').removeAttribute('aria-pressed')
 try{
  const module=await import('./discover.js')
  if(signal.aborted)return
  await module.discover(api,call,(items       )=>{
   if(signal.aborted)return
   replace(items.length?items.map(t=>({...t,title:t.track,color:spineColor(t.uri)})):demos)
   $('#back').removeAttribute('aria-pressed')
   $('.brand').hidden=false
  },message,signal,()=>goRoom(path,false))
 }catch(e){if(!signal.aborted)fail(e)}
}
$('#back').className='home'
$('#back').onclick=()=>{if(library)goRoom('/');else closeRecord()}
$('#open').onclick=async()=>{if(library)await goRoom('/');if(!open)pull(focusIndex)}
if(location.protocol!=='file:'){
 for(const a of document.querySelectorAll                   ('nav a')){
  a.onclick=e=>{e.preventDefault();goRoom(a.dataset.view)}
 }
 window.onpopstate=()=>goRoom(routePath(),false)
}
setInterval(tick,400)
setInterval(()=>{if(!busy&&api.active()&&!device)poll()},12000)
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&api.active())poll()})
/* Search and queue share a single dialog across all room views. */
$('nav').insertAdjacentHTML('beforeend',`
<button id="nowMusic" aria-label="正在播放" title="正在播放 (N)"><svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><circle cx="10" cy="10" r="2.5"/><path d="M5 10a5 5 0 0 1 5-5"/></svg></button>
<button id="findMusic" aria-label="搜尋歌曲" title="搜尋歌曲 (/)"><svg viewBox="0 0 20 20"><circle cx="8" cy="8" r="5.8"/><path d="m12 12 6 6"/></svg></button>
<button id="upNext" aria-label="待播清單" title="待播清單 (Q)"><svg viewBox="0 0 20 20"><path d="M2 4h16M2 10h8M2 16h8"/><path d="M14 9v8l5-4Z" fill="currentColor"/></svg></button>`)
document.body.insertAdjacentHTML('beforeend',`
<dialog id="requests" aria-label="唱片播放器">
 <div class="requestBar"><button id="nowTab">正在播放</button><button id="songsTab">歌單</button><button id="findTab">搜尋</button><button id="nextTab">待播清單</button><button id="endRequests" aria-label="關閉">×</button></div>
 <select id="pickList" aria-label="選擇歌單" hidden></select>
 <section hidden id="liveRecord">
  <div id="liveStatus"></div>
  <div class="liveDeck"><button id="liveDisc"><i></i></button><img id="liveArt" alt="" hidden></div>
  <h2 id="liveTitle" aria-live="polite"></h2><div id="liveArtist"></div><div id="liveAlbum"></div>
  <a id="liveLink" target="_blank" rel="noopener">Spotify ↗</a>
  <div class="liveTimeline"><span id="vinylTime"></span><input id="vinylSeek" type="range" min="0" max="1000" aria-label="播放進度"><span id="vinylLength"></span></div>
  <div class="liveButtons"><button id="vinylPrev" aria-label="上一首">◀◀</button><button id="vinylToggle"></button><button id="vinylNext" aria-label="下一首">▶▶</button></div>
 </section>
 <form id="findForm"><input type="search" maxlength="250" placeholder="歌名、藝人或專輯" aria-label="搜尋歌曲" autocomplete="off" required><button>搜尋</button></form>
 <div class="requestInfo"><span id="requestNote" role="status"></span><button id="refreshNext">重新整理</button></div>
 <div id="matches"></div>
</dialog>`)
const requests=document.querySelector                   ('#requests') ;
const queryInput=document.querySelector                  ('#findForm input') ;
const matches=$('#matches'), note=$('#requestNote')
let requestID=0,requestBusy=false
function openPanel(tab       ){
 ++requestID
 dismiss()
 if(!requests.open)requests.showModal()
 requests.dataset.panel=tab
 for(const button of requests.querySelectorAll('.requestBar button:not(#endRequests)')){
  button.setAttribute('aria-pressed',String(button.id===tab))
 }
 $('#findForm').hidden=tab!=='findTab'
 $('#refreshNext').hidden=tab!=='nextTab'
 $('#pickList').hidden=tab!=='songsTab'
 $('#liveRecord').hidden=tab!=='nowTab'
 matches.hidden=tab==='nowTab'
 matches.replaceChildren();matches.scrollTop=0;note.textContent=''
 return requestID
}
const picker=document.querySelector                   ('#pickList') ;
async function browsePlaylist(key=picker.value||lists.value){
 const id=openPanel('songsTab')
 if(!api.active()){
  picker.hidden=true
  note.textContent='Demo · 無聲預覽'
  demos.forEach(song=>resultRow(song,true))
  return
 }
 picker.replaceChildren(...Array.from(lists.options,p=>new Option(p.text,p.value)))
 if(!picker.options.length){picker.hidden=true;note.textContent='目前沒有可用的歌單。';return}
 if(Array.from(picker.options).some(p=>p.value===key))picker.value=key
 const selected=picker.value
 async function page(offset       ){
  if(id!==requestID)return
  $('#moreTracks')?.remove()
  note.textContent='正在讀取曲目…'
  let next=offset
  try{
   const data=await call('playlist-items?id='+encodeURIComponent(selected)+'&offset='+offset)
   if(id!==requestID)return
   for(const song of data.items)resultRow(song,true)
   note.textContent=matches.childElementCount?'▶ 立即播放　＋ 加入待播':data.next!=null?'這一批沒有可播放的歌曲。':'歌單中沒有可播放的歌曲。'
   next=data.next
  }catch(e){
   if(id!==requestID)return
   note.textContent=e instanceof Error?e.message:'無法讀取歌單。'
  }
  if(next!=null){
   const more=document.createElement('button')
   more.id='moreTracks';more.textContent=next===offset?'重試':'載入更多歌曲'
   more.onclick=()=>page(next)
   matches.append(more)
  }
 }
 await page(0)
}
picker.onchange=()=>browsePlaylist(picker.value)
$('#songsTab').onclick=()=>browsePlaylist()
const vinylSeek=document.querySelector                  ('#vinylSeek') ;
function vinylTime(){
 if(!requests.open||requests.dataset.panel!=='nowTab')return
 const ms=elapsed()
 $('#vinylTime').textContent=fmt(ms)
 $('#vinylLength').textContent=fmt(duration)
 vinylSeek.disabled=!duration
 if(!vinylSeek.matches(':active'))vinylSeek.value=String(duration?Math.round(ms/duration*1000):0)
}
function renderLive(){
 if(!requests.open||requests.dataset.panel!=='nowTab')return
 const song=api.active()?(currentSong||records.find(r=>r.uri===uri&&uri)):demos[demoIndex]
 const cover=document.querySelector                  ('#liveArt') ;
 const link=document.querySelector                   ('#liveLink') ;
 const active=!!song&&playing
 const panel=$('#liveRecord')
 panel.classList.toggle('spinning',active)
 panel.style.setProperty('--label',song?.color||spineColor(song?.uri||'idle'))
 const title=song?.track||'目前沒有歌曲'
 if($('#liveTitle').textContent!==title)$('#liveTitle').textContent=title
 $('#liveArtist').textContent=song?.artist||'從歌單或搜尋選一首歌開始播放'
 $('#liveAlbum').textContent=song?.title!==song?.track?song?.title||'':''
 $('#liveStatus').textContent=song?(active?'NOW PLAYING':'PAUSED'):'STANDBY'
 cover.hidden=!song?.image
 if(song?.image&&cover.getAttribute('src')!==song.image)cover.src=song.image
 link.hidden=!song?.url
 if(song?.url)link.href=song.url
 $('#vinylToggle').textContent=active?'Ⅱ':'▶'
 for(const button of panel.querySelectorAll                   ('button')){
  button.disabled=!song
  if(button.id==='liveDisc'||button.id==='vinylToggle')button.setAttribute('aria-label',active?'暫停':'播放')
 }
 vinylTime()
}
function showLive(refresh=true){
 openPanel('nowTab')
 clearBlind()
 renderLive()
 if(refresh&&api.active())poll()
}
$('#nowTab').onclick=$('#nowMusic').onclick=$('#readout b').onclick=()=>showLive()
window.addEventListener('roomstate',renderLive)
async function liveAction(action       ){
 if(requestBusy)return
 requestBusy=true;note.textContent=''
 try{
  if(api.active()){
   if(action==='seek')await sendCommand('seek',[],Math.round(duration*Number(vinylSeek.value)/1000))
   else await sendCommand(action==='toggle'?(playing?'pause':'play'):action)
  }else if(action==='seek')stamp(duration*Number(vinylSeek.value)/1000,duration)
  else if(action==='toggle'){stamp(elapsed(),duration);playing=!playing;sync()}
  else{
   demoIndex=action==='next'&&queue.length?queue.shift() :(demoIndex+(action==='next'?1:-1)+demos.length)%demos.length
   if(!library)select(demoIndex)
   stamp(0,210000);playing=true;sync()
  }
  renderLive()
 }catch(e){if(requests.dataset.panel==='nowTab')note.textContent=e instanceof Error?e.message:'播放失敗'}
 finally{requestBusy=false}
}
vinylSeek.onchange=()=>liveAction('seek')
$('#liveDisc').onclick=$('#vinylToggle').onclick=()=>liveAction('toggle')
$('#vinylPrev').onclick=()=>liveAction('previous')
$('#vinylNext').onclick=()=>liveAction('next')

function resultRow(song     ,adding        ,now=false){
 const row=document.createElement('div')
 row.className='matchRow'
 row.innerHTML='<img alt=""><div><b></b><small></small></div>'
 const art=row.querySelector('img') ;
 if(song.image)art.src=song.image
 else art.style.background='#dedee4'
 row.querySelector('b') .textContent=song.track
 row.querySelector('small') .textContent=song.artist
 if(song.url){
  const link=document.createElement('a')
  link.href=song.url;link.target='_blank';link.rel='noopener';link.textContent='Spotify ↗'
  link.setAttribute('aria-label',song.track+' · Spotify')
  row.querySelector('div') .append(link)
 }
 function action(label       ,text       ,play        ){
  const b=document.createElement('button')
  b.textContent=text;b.title=label;b.setAttribute('aria-label',label+' '+song.track)
  b.onclick=async()=>{
   if(requestBusy)return
   const id=requestID
   requestBusy=true;b.disabled=true
   try{
    if(song.uri){
     await sendCommand(play?'play':'queue',[song.uri])
     if(play&&uri===song.uri){
      currentSong=song;clearBlind()
      const index=records.findIndex(r=>r.uri===uri)
      if(!library&&index>=0)select(index)
      else if(open)closeRecord()
      sync()
     }
    }else{
     const i=demos.indexOf(song)
     if(play){
      if(library)await goRoom('/')
      clearBlind();select(i);demoIndex=i;playing=true;stamp(0,210000);sync()
     }else queue.push(i)
    }
    if(id!==requestID)return
    if(play&&requests.dataset.panel==='songsTab')showLive(false)
    else if(play){requests.close();message('播放中 · '+song.track)}
    else{note.textContent='已加入待播 · '+song.track;b.textContent='✓'}
   }catch(e){if(id===requestID)note.textContent=e instanceof Error?e.message:'操作失敗'}
   finally{requestBusy=false;b.disabled=false}
  }
  row.append(b)
 }
 if(!now)action('立即播放','▶',true)
 if(adding)action('加入待播','＋',false)
 matches.append(row)
}
async function showRequests(search        ,submit=false){
 const id=openPanel(search?'findTab':'nextTab')
 const live=api.active()
 try{
  if(search){
   queryInput.focus()
   const term=queryInput.value.trim()
   if(!submit||!term){
    note.textContent=live?'輸入關鍵字，按 Enter 搜尋 Spotify':'Demo · 搜尋展示唱片，登入後可搜尋 Spotify'
    if(!live)demos.slice(0,6).forEach(s=>resultRow(s,true))
    return
   }
   note.textContent='搜尋中…'
   const items       =live?await call('search?q='+encodeURIComponent(term)):
    demos.filter(s=>[s.track,s.artist,s.title].some(v=>v.toLowerCase().includes(term.toLowerCase())))
   if(id!==requestID)return
   note.textContent=items.length?(live?'Spotify · 歌曲':'Demo · 展示唱片'):'找不到歌曲，請換個關鍵字。'
   items.forEach(s=>resultRow(s,true))
  }else{
   note.textContent='正在讀取待播清單…'
   const data=live?await call('queue'):{current:demos[demoIndex],items:queue.map(i=>demos[i])}
   if(id!==requestID)return
   note.textContent=live?'Spotify · 播放佇列':'Demo · 無聲預覽'
   if(data.current){
    matches.insertAdjacentHTML('beforeend','<h3>目前曲目</h3>')
    resultRow(data.current,false,true)
   }
   matches.insertAdjacentHTML('beforeend','<h3>接下來播放</h3>')
   if(!data.items.length)matches.insertAdjacentHTML('beforeend','<p>還沒有待播歌曲。搜尋歌曲後，按 ＋ 加入。</p>')
   data.items.forEach((s     )=>resultRow(s,false))
  }
 }catch(e){if(id===requestID)note.textContent=e instanceof Error?e.message:'載入失敗'}
}
$('#findMusic').onclick=$('#findTab').onclick=()=>showRequests(true,!!queryInput.value.trim())
$('#upNext').onclick=$('#nextTab').onclick=$('#refreshNext').onclick=()=>showRequests(false)
$('#findForm').onsubmit=e=>{e.preventDefault();showRequests(true,true)}
$('#endRequests').onclick=()=>requests.close()
requests.onclose=()=>{if(requests.open)return;requestID++;matches.replaceChildren();note.textContent=''}
requests.onclick=e=>{
 const rect=requests.getBoundingClientRect()
 if(e.target===requests&&(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom))requests.close()
}
document.addEventListener('keydown',e=>{
 if(requests.open&&requests.dataset.panel==='nowTab'&&e.code==='Space'&&!(e.target           )?.closest('button,input,select,a')){
  e.preventDefault();if(!e.repeat&&!($('#vinylToggle')                     ).disabled)liveAction('toggle')
  return
 }
 if(requests.open||e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.isComposing||(e.target           )?.closest('input,textarea,select,[contenteditable]'))return
 if(e.key.toLowerCase()==='n'){e.preventDefault();showLive();return}
 if(e.key.toLowerCase()==='l'){e.preventDefault();browsePlaylist();return}
 if(e.key==='/'||e.key.toLowerCase()==='q'){
  e.preventDefault();showRequests(e.key==='/')
 }
})

outputLabel()
init().then(()=>{if(routePath()!=='/')goRoom(routePath(),false)})

