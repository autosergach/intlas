import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {safePath,writeJson} from './files.js';
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
type Runtime={url:string; token:string};
export async function runningRuntime(root:string,allowChecks=false):Promise<Runtime|null>{
 const record=safePath(root,'.intlas/runtime.json',true);
 if(!fs.existsSync(record))return null;
 const info=JSON.parse(fs.readFileSync(record,'utf8'));
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url))throw new Error('Invalid local runtime address.');
 if(typeof info.token!=='string'||!/^[a-f0-9]{64}$/.test(info.token)){
  try{await fetch(info.url+'/health',{signal:AbortSignal.timeout(1000),redirect:'error'});}
  catch{return null;}
  throw new Error('Stop the previous Intlas runtime with its original version before upgrading.');
 }
 let response:Response;
 try{response=await fetch(info.url+'/health',{headers:{'X-Intlas-Token':info.token},signal:AbortSignal.timeout(1000),redirect:'error'});}
 catch{return null;}
 if(!response.ok)return null;
 const health=await response.json() as {root?:string;allowChecks?:boolean};
 if(health.root!==root)return null;
 if(allowChecks&&!health.allowChecks)throw new Error('Stop the current runtime and restart it with --allow-checks.');
 return {url:info.url,token:info.token};
}
export async function connectRuntime(root:string,allowChecks=false){
 const record=safePath(root,'.intlas/runtime.json',true);
 const probe=()=>runningRuntime(root,allowChecks);
 let info=await probe();if(info)return info;
 fs.mkdirSync(path.dirname(record),{recursive:true});
 const log=fs.openSync(safePath(root,'.intlas/runtime.log',true),'a',0o600);
 const child=spawn(process.execPath,[fileURLToPath(new URL('./cli.js',import.meta.url)),'daemon','--project',root,...allowChecks?['--allow-checks']:[]],{detached:true,stdio:['ignore',log,log]});child.unref();fs.closeSync(log);
 for(let i=0;i<900;i++){await delay(100);info=await probe();if(info)return info;}
 throw new Error('Could not start Intlas. Check .intlas/runtime.log.');
}
export async function remoteCall(info:{url:string;token:string},name:string,args:unknown){const r=await fetch(info.url+'/rpc',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Intlas-Token':info.token},body:JSON.stringify({name,args})});const data=await r.json() as any;if(!r.ok)throw new Error(data.error);return data;}
export function lockRuntime(root:string){
 const lock=safePath(root,'.intlas/runtime.lock',true);fs.mkdirSync(path.dirname(lock),{recursive:true});
 for(let retry=0;retry<2;retry++)try{fs.mkdirSync(lock);fs.writeFileSync(path.join(lock,'pid'),String(process.pid));return ()=>fs.rmSync(lock,{recursive:true,force:true});}catch(e){
  try{const pid=Number(fs.readFileSync(path.join(lock,'pid'),'utf8'));if(pid>0){try{process.kill(pid,0);return null;}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')return null;fs.rmSync(lock,{recursive:true,force:true});continue;}}}catch{try{if(Date.now()-fs.statSync(lock).mtimeMs>30000){fs.rmSync(lock,{recursive:true,force:true});continue;}}catch{}}
  return null;
 }
 return null;
}
export function recordRuntime(root:string,url:string,token:string){writeJson(root,'.intlas/runtime.json',{pid:process.pid,url,token});}
