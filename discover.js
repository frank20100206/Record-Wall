import {rediscover,shuffle} from './dates.js'
export async function discover(api,call,onItems,message,signal,againView){
 const top=new URL(location.href).searchParams.get('view')==='top'
 const title=top?'Instant Playlist Snapshot':'Saved Tracks Archaeologist'
 const intro=top?'把最近常聽的 20 首歌，依照現在的順序存成一份私人歌單。':'找回往年今天收藏的歌，或隨機重聽一年前的收藏。'
 document.title=title+' · Record Wall'
 const panel=document.querySelector('#collection')
 panel.innerHTML=`
 <div class="results">
 <section class="liner">
 <div class="edition">RECORD WALL　 /　 ${top?'SIDE A':'SIDE B'}</div>
 <h1>${top?'Top 20':'Rediscover'}</h1>
 <p class="intro">${intro}</p>
 <button class="solid" id="signin" hidden>Log in with Spotify</button>
 <p id="notice" role="status"></p><progress aria-label="正在載入" hidden></progress>
 <button type="button" id="showForm" hidden aria-expanded="false">＋ 建立歌單</button><form hidden><label>Playlist name<input name="name" value="My Top Tracks" required maxlength="100"></label>
 <label>Description<textarea maxlength="300" name="description">My current favorites.</textarea></label>
 <button class="solid">Create playlist</button><p class="error" role="status"></p></form>
 <div class="feature" hidden><button id="featuredPlay"><img alt=""></button><div><h2></h2><button class="solid" id="shuffle" hidden>Shuffle</button></div></div>
 </section>
 <section class="tracks"><div class="trackHead">${top?'Tracklist':'Saved tracks'}<span>Play　/　Spotify ↗</span></div><ol></ol></section>
 </div>
 <section id="done" hidden><div class="edition">Record Wall　 /　 Side A</div><h2>私人歌單已建立</h2><p></p><a class="solid" target="_blank" rel="noopener">Open in Spotify ↗</a><button id="again">Make another</button></section>`
 const get=s=>panel.querySelector(s)
 const notice=get('#notice'),form=get('form'),button=get('form button'),spinner=get('progress')
 const signIn=get('#signin')
 signIn.onclick=api.login

 function error(e){
  const target=form.hidden?notice:get('.error')
  target.textContent=e.status?e.message:'網路連線失敗，請重新整理後再試。'
  if(e.status===401){signIn.hidden=false;document.querySelector('#login').textContent='⇥ Login with Spotify';form.hidden=true;notice.textContent=e.message}
  if(e.status===429||e.status===401)button.disabled=true
 }

 let current='',playing=false,sending=false,revision=0,stopped=false
 function highlight(){
  for(const row of panel.querySelectorAll('li')){
   const active=row.dataset.uri===current&&playing
   row.classList.toggle('listening',active)
   const play=row.querySelector('button')
   play.setAttribute('aria-label',(active?'暫停 ':'播放 ')+row.querySelector('b').textContent)
   play.querySelector('i').textContent=active?'Ⅱ':'▶'
  }
  const first=get('li')
  if(first)get('#featuredPlay').setAttribute('aria-label',first.querySelector('button').getAttribute('aria-label'))
 }
 async function toggleSong(song,items){
  if(sending||signal.aborted||stopped)return
  sending=true;revision++
  panel.setAttribute('aria-busy','true')
  try{
   const same=current===song.uri&&api.sameDevice()
   const pause=same&&playing
   const i=items.indexOf(song)
   const uris=[...items.slice(i),...items.slice(0,i)].slice(0,44).map(t=>t.uri)
   await api.command(pause?'pause':'play',same?[]:uris)
   playing=!pause;current=song.uri
   highlight()

  }catch(e){
   message(e.status?e.message:'播放失敗，請檢查網路連線。')
   if(e.status===429)stopped=true
  }finally{sending=false;panel.removeAttribute('aria-busy')}
 }
 function render(items){
  if(signal.aborted)return
  onItems(items)
  panel.classList.add('populated')
  if(!top&&items.length){
   get('.feature').hidden=false
   get('#featuredPlay').onclick=()=>toggleSong(items[0],items)
   get('.feature img').hidden=!items[0].image
   if(items[0].image)get('.feature img').src=items[0].image
  }
  const list=get('ol')
  list.scrollTop=0
  list.replaceChildren()
  for(const t of items){
   const row=document.createElement('li')
   row.dataset.uri=t.uri
   row.innerHTML='<button class="song"><img alt=""><div><b></b><small></small><time></time></div><i aria-hidden="true">▶</i></button><a target="_blank" rel="noopener" aria-label="Open in Spotify">↗</a>'
   row.querySelector('button').onclick=()=>toggleSong(t,items)
   row.querySelector('a').setAttribute('aria-label','Open in Spotify · '+t.track)
   row.querySelector('a').href=t.url
   if(t.image)row.querySelector('img').src=t.image
   else row.querySelector('img').remove()
   row.querySelector('b').textContent=t.track
   row.querySelector('small').textContent=t.artist
   if(t.added_at)row.querySelector('time').textContent='Saved '+new Date(t.added_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
   list.append(row)
  }
  current=api.now().uri;playing=api.now().playing;highlight()
 }
 async function topTracks(){
  const {items,key}=await call('top')
  if(!items.length){notice.textContent='Spotify 還沒有足夠的聆聽紀錄。多聽些音樂後再回來吧。';return}
  notice.textContent=''
  render(items);form.hidden=false
  const toggle=get('#showForm')
  toggle.hidden=false;toggle.onclick=()=>{
   const expanded=form.classList.toggle('expanded')
   toggle.setAttribute('aria-expanded',String(expanded))
   toggle.textContent=expanded?'− 收起表單':'＋ 建立歌單'
  }
  form.onsubmit=async e=>{
   e.preventDefault()
   if(button.disabled)return
   const fields=Object.fromEntries(new FormData(form))
   if(!fields.name.trim()){get('.error').textContent='請輸入歌單名稱。';return}
   button.disabled=true;button.textContent='Saving…';get('.error').textContent=''
   try{
    const {url}=await call('create',{...fields,key});if(signal.aborted)return
    get('.results').hidden=true;document.querySelector('#rack').inert=true;get('#done').hidden=false
    get('#done a').href=url;get('#done p').textContent=fields.name
    get('#again').onclick=againView
    panel.scrollTop=0
   }catch(e){button.disabled=false;button.textContent='Create playlist';error(e)}
  }
 }
 async function saved(){
  const all=[]
  let offset=0
  do{
   const page=await call('saved?offset='+offset);if(signal.aborted)return
   all.push(...page.items);offset=page.next
  }while(offset!==null)
  notice.textContent=''
  if(!all.length){notice.textContent='收藏庫還沒有歌曲。先到 Spotify 收藏喜歡的歌吧。';return}
  const {sameDay,older}=rediscover(all)
  let visible=sameDay
  function again(){
   visible=shuffle(older,visible)
   get('h2').textContent='Saves you might have forgotten'
   render(visible)
  }
  if(sameDay.length){get('h2').textContent='On this day · 往年今天';render(sameDay)}
  else if(older.length)again()
  else notice.textContent='今天沒有往年收藏，也還沒有超過一年的歌曲。改天再來看看！'
  get('#shuffle').hidden=!older.length
  get('#shuffle').onclick=again
 }
 try{
  await api.callback();if(signal.aborted)return
  if(!api.active()){
   signIn.hidden=false
   if(location.search.includes('notice'))notice.textContent='請確認本機 .env 與 Dashboard 的設定，再登入一次。'
   return
  }
  document.querySelector('#login').textContent='⇥　Logout'
  spinner.hidden=false
  const me=await api.profile();if(signal.aborted)return
  document.querySelector('#name').textContent=me.display_name||'Spotify'
  if(me.images?.[0]?.url)document.querySelector('#avatar').src=me.images[0].url
  document.querySelector('.brand').hidden=false
  notice.textContent=top?'正在取得常聽曲目…':'正在逐頁載入收藏，曲目較多時請稍候…'
  await (top?topTracks():saved())
  if(get('li')){
   const update=()=>{current=api.now().uri;playing=api.now().playing;highlight()}
   window.addEventListener('roomstate',update,{signal})
   update()
  }
 }catch(e){error(e)}finally{spinner.hidden=true}
}

