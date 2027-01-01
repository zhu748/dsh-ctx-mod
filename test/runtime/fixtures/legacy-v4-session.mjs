// Entirely synthetic bound session recorded by the former 0.0.2 release.
export function syntheticV4Session(){
 const sid='legacy-v4-synthetic-search'
 const rows=Array.from({length:146},(_,seq)=>({seq,time:1700000000000+seq,type:'user/message',
   data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'İ😃\0 ÉCOLE legacy '+seq}]}}))
 return {id:sid,header:{id:sid,createdAt:1700000000000},get seq(){return rows.length},
    readEvents:async(a,b)=>rows.slice(a,b),rows}
}
