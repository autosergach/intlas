import {parentPort} from 'node:worker_threads';
import {indexProject} from './indexer.js';
import {hash,scan} from './files.js';
let previous='';
parentPort!.on('message',({root})=>{
 try{
  const scanned=scan(root);const signature=hash(JSON.stringify(scanned.files.map(f=>[f.path,f.hash])));
  if(signature===previous){parentPort!.postMessage({unchanged:true,coverage:{warnings:scanned.warnings,excludedCount:scanned.excludedCount,exclusions:scanned.exclusions}});return;}
  const index=indexProject(root);previous=index.sourceHash;parentPort!.postMessage({index});
 }catch(e){parentPort!.postMessage({error:e instanceof Error?e.message:String(e)});}
});
