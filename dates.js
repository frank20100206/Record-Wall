// Use UTC for both sides of the comparison, including the displayed date.
export function rediscover(items,today=new Date()){
 const current=today.toISOString().slice(0,10)
 const lastYear=String(today.getUTCFullYear()-1)+current.slice(4)
 const sameDay=items.filter(t=>t.added_at.slice(5,10)===current.slice(5)&&t.added_at.slice(0,4)<current.slice(0,4))
 return {sameDay,older:items.filter(t=>t.added_at.slice(0,10)<lastYear)}
}
export function shuffle(items,previous=[]){
 const pool=[...items]
 for(let i=pool.length-1;i>0;i--){
  const j=Math.floor(Math.random()*(i+1))
  ;[pool[i],pool[j]]=[pool[j],pool[i]]
 }
 if(pool.length>10&&pool.slice(0,10).every(t=>previous.includes(t))){
  ;[pool[0],pool[10]]=[pool[10],pool[0]]
 }else if(pool.length>1&&pool.every((t,i)=>previous[i]===t))pool.push(pool.shift())
 return pool.slice(0,10)
}
