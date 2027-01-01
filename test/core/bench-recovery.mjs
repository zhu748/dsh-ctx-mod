// Run with a source checkout as cwd (same fixture for old and new). Warmed process medians; no model or network.
import {pathToFileURL} from 'node:url';
const {prepareEntry,buildHandoff}=await import(pathToFileURL(process.cwd()+'/src/core/index.js'));
const u={seq:1,ts:1,role:'user',isPerson:true,window:1,text:'Continue.'}, e={title:'Keep editing',text:'Progress',status:'in_progress',next_step:'Run tests',ts:100,window:1,through:1,request_ref:1};
const ledger=Array.from({length:35000},(_,i)=>({...e,seq:i+1,task_id:'task-'+i%10000})),s={history:[u],ledger,window:1,cwd:'/p',now:20};
await prepareEntry({...e,task_id:'task-0',next_step:undefined},s);
const times=[];for(let i=0;i<9;i++){const start=performance.now();await prepareEntry({...e,task_id:'task-0',next_step:undefined},s);times.push(performance.now()-start)}
console.log('35000 ledger append inherit, median ms:',times.sort((a,b)=>a-b)[4].toFixed(2));
const other={...u,text:'A'.repeat(320000)+'必须采用方案 X。'},snap={...s,ledger:[],history:[other],emergency:true,budget:160};
await buildHandoff(snap);const ts=[];for(let i=0;i<5;i++){const start=performance.now();await buildHandoff(snap);ts.push(performance.now()-start)}console.log('320k single decision emergency 160, median ms:',ts.sort((a,b)=>a-b)[2].toFixed(2));
