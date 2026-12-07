import fs from 'node:fs';
import {Worker} from 'node:worker_threads';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { hash, readSafe, safePath, scan, writeJson } from './files.js';
import { indexProject, type Index } from './indexer.js';
import { IntlasError, ManifestSchema, normalizeLegacy, RuleSchema, type Manifest, type Rule, type Confirmation, type CheckResult } from './model.js';

export class Intlas {
 readonly root:string;
 index!:Index; manifest!:Manifest; snapshotId='';
 private previousEdges:Index['edges']=[]; private sourceSignature=''; private baseline=new Map<string,string>();
 private confirmations:Record<string,Confirmation>={}; private results:Record<string,CheckResult>={};
 private trustedChecks=new Map<string,string>();private running=false;
 readonly allowChecks:boolean;
 private worker?:Worker; private pendingIndex?:Promise<void>; private background=false; private lastIndexAt=0;
 constructor(root:string,allowChecks=false){
  if(!fs.existsSync(root)||!fs.statSync(root).isDirectory())throw new IntlasError('INVALID_PROJECT','Project directory not found.');
  this.root=fs.realpathSync(root);this.allowChecks=allowChecks;this.refresh();
  for(const c of this.manifest.checks)this.trustedChecks.set(c.id,hash(JSON.stringify(c)));
 }
 async refreshAsync(force=false):Promise<void>{
  if(this.pendingIndex)return this.pendingIndex;
  if(!force&&Date.now()-this.lastIndexAt<250)return;
  if(!this.worker){this.worker=new Worker(new URL('./index-worker.js',import.meta.url));this.worker.unref();}
  const worker=this.worker;
  this.pendingIndex=new Promise<void>((resolve,reject)=>{
   const clean=()=>{worker.off('message',receive);worker.off('error',failed);};
   const failed=(e:Error)=>{clean();reject(e);};
   const receive=(message:any)=>{clean();if(message.error){reject(new Error(message.error));return;}
    if(message.index){this.previousEdges=this.index.edges;this.index=message.index;}
    if(message.coverage)Object.assign(this.index,message.coverage);
    try{this.background=true;this.lastIndexAt=Date.now();this.sourceSignature='';this.ensure();resolve();}catch(error){reject(error);}
   };
   worker.once('message',receive);worker.once('error',failed);worker.postMessage({root:this.root});
  }).finally(()=>{this.pendingIndex=undefined;});return this.pendingIndex;
 }
 close(){void this.worker?.terminate();}
 private load(){
  let text:string;
  try{text=readSafe(this.root,'.intlas/project.json',true);}catch(e){
   if(!(e instanceof IntlasError&&e.code==='FILE_NOT_FOUND'))throw e;
   return ManifestSchema.parse({schemaVersion:1,name:path.basename(this.root),description:'Ask the connected agent to scan this project.'});
  }
  try{return ManifestSchema.parse(normalizeLegacy(JSON.parse(text)));}catch(e){throw new IntlasError('INVALID_MANIFEST',`Invalid .intlas/project.json: ${e instanceof Error?e.message:'JSON'}`);}
 }
 private loadRecords<T>(file:string):Record<string,T>{
  try{const parsed=JSON.parse(readSafe(this.root,file,true));if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')return {};return parsed;}
  catch(e){if(e instanceof IntlasError&&e.code==='FILE_NOT_FOUND')return {};throw new IntlasError('INVALID_STATE',`Could not read ${file}. Check or remove the damaged local cache.`);}
 }
 ensure(){
  const manifest=this.load();const scanned=this.background?this.index:scan(this.root);
  if(this.index&&!this.background){this.index.warnings=scanned.warnings;this.index.excludedCount=scanned.excludedCount;this.index.exclusions=scanned.exclusions;}
  const signature=hash(JSON.stringify([manifest,scanned.files.map(f=>[f.path,f.hash]),process.version,process.platform,process.arch]));
  if(signature!==this.sourceSignature){
   const scannedHash=hash(JSON.stringify(scanned.files.map(f=>[f.path,f.hash])));
   const next=this.background||this.index?.sourceHash===scannedHash?this.index:indexProject(this.root);
   // Verify the snapshot was not assembled across an in-flight edit.
   if(next.sourceHash!==hash(JSON.stringify(scanned.files.map(f=>[f.path,f.hash]))))throw new IntlasError('SNAPSHOT_CHANGED','The project changed while reading. Retry the request.');
   if(this.index&&next!==this.index)this.previousEdges=this.index.edges;
   this.index=next;this.manifest=manifest;this.sourceSignature=signature;this.snapshotId=signature.slice(0,20);
  }
  this.confirmations=this.loadRecords<Confirmation>('.intlas/confirmations.json');
  this.results=this.loadRecords<CheckResult>('.intlas/results.json');
 }
 refresh(){this.ensure();const changed=this.changedFiles();this.baseline=new Map(this.index.files.map(f=>[f.path,f.hash]));return {snapshotId:this.snapshotId,indexedAt:this.index.indexedAt,files:this.index.files.length,changesSincePreviousBaseline:changed};}
 changedFiles(){const current=new Map(this.index.files.map(f=>[f.path,f.hash]));return [...new Set([...current.keys(),...this.baseline.keys()])].filter(f=>current.get(f)!==this.baseline.get(f));}
 evidence(ref:string){
  const [file,symbolName]=ref.split('#');
  try{safePath(this.root,file);}catch{return {ref,file,status:'excluded' as const};}
  const record=this.index.files.find(f=>f.path===file);
  if(!record)return {ref,file,status:'missing' as const};
  const range=symbolName?.match(/^L(\d+)(?:-L?(\d+))?$/);
  if(range){const line=Number(range[1]),endLine=Number(range[2]??range[1]);const count=this.index.contents.get(file)!.split('\n').length;if(line<1||endLine<line||endLine>count)return {ref,file,status:'invalid_range' as const,hash:record.hash};return {ref,file,status:'available' as const,hash:record.hash,line,endLine};}
  const symbol=symbolName?this.index.symbols.find(s=>s.id===`symbol:${ref}`):undefined;
  if(symbolName&&!symbol)return {ref,file,status:'unresolved_symbol' as const,hash:record.hash};
  return {ref,file,status:'available' as const,hash:record.hash,line:symbol?.line??1,endLine:symbol?.endLine};
 }
 dependencyFiles(refs:string[]){
  const files=new Set(refs.map(r=>r.split('#')[0]));let grew=true;
  while(grew){grew=false;for(const e of this.index.edges.filter(e=>e.relation==='imports'))if(files.has(e.from.slice(5))&&!files.has(e.to.slice(5))){files.add(e.to.slice(5));grew=true;}}
  return [...new Set([...refs,...files])].sort();
 }
 private fingerprint(rule:Rule){
  const checkRefs=rule.checkIds.flatMap(id=>this.manifest.checks.find(c=>c.id===id)?.refs??[]);
  const refs=[...this.dependencyFiles([...rule.sources,...rule.code,...checkRefs])];
  const evidence=refs.map(r=>this.evidence(r));
  return {fingerprint:hash(JSON.stringify([rule,evidence,rule.checkIds.map(id=>this.manifest.checks.find(c=>c.id===id))])),evidence};
 }
 ruleView(rule:Rule){
  const {fingerprint,evidence}=this.fingerprint(rule);const confirmation=this.confirmations[rule.id];
  const missing=evidence.some(e=>e.status!=='available');
  const status=missing?'missing_evidence':!confirmation?'unconfirmed':confirmation.fingerprint!==fingerprint?'stale':'confirmed';
  return {...rule,status,evidence,confirmation:confirmation??null,checks:rule.checkIds.map(id=>this.checkView(id)),note:'Confirmation records a human decision about the rule and its sources. A passing test does not prove the rule in every case.'};
 }
 checkView(id:string):CheckResult&{title:string;command:string[];enabled:boolean}{
  const check=this.manifest.checks.find(c=>c.id===id);if(!check)throw new IntlasError('CHECK_NOT_FOUND','Check not found.');
  const previous=this.results[id];const result=previous??{id,status:'not_run' as const,snapshotId:this.snapshotId,at:'',durationMs:0,output:'',exitCode:null};
  return {...result,status:previous&&previous.snapshotId!==this.snapshotId?'stale':result.status,title:check.title,command:check.command,enabled:this.allowChecks&&this.trustedChecks.get(id)===hash(JSON.stringify(check))};
 }
 overview(){
  this.ensure();const rules=this.manifest.rules.map(r=>this.ruleView(r));
  return {name:this.manifest.name,description:this.manifest.description,snapshotId:this.snapshotId,indexedAt:this.index.indexedAt,
   stats:{files:this.index.files.length,symbols:this.index.symbols.length,edges:this.index.edges.length,features:this.manifest.features.length,rules:rules.length,confirmed:rules.filter(r=>r.status==='confirmed').length,stale:rules.filter(r=>r.status==='stale').length},
   features:this.manifest.features.map(f=>({id:f.id,title:f.title,description:f.description,ruleCount:rules.filter(r=>r.featureIds.includes(f.id)).length,attention:rules.filter(r=>r.featureIds.includes(f.id)&&r.status!=='confirmed').length})),
   rules:rules.map(r=>({id:r.id,title:r.title,status:r.status,featureIds:r.featureIds,checkIds:r.checkIds})),
   checks:this.manifest.checks.map(c=>this.checkView(c.id)),
   coverage:{languages:['TypeScript','TSX'],method:'TypeScript Compiler API: static imports and symbol references',files:this.index.files.length,excludedCount:this.index.excludedCount,exclusions:this.index.exclusions,unresolvedImports:this.index.unresolved.slice(0,40),unresolvedImportsTotal:this.index.unresolved.length,warnings:this.index.warnings.slice(0,20),limitations:['Goals, behavior, and rules are provided in .intlas/project.json. The server does not automatically infer business meaning.','Dynamic calls, external dependencies, dependency injection, and runtime flows are not fully covered.','The impact graph is conservative: import dependencies may include unaffected code.','This is not a security audit, proof of correctness, or a complete call graph.']},
   changesSinceRefresh:this.changedFiles(),allowChecks:this.allowChecks};
 }
 inspect(id:string){
  this.ensure();const feature=this.manifest.features.find(f=>f.id===id);
  if(feature){const rules=this.manifest.rules.filter(r=>r.featureIds.includes(id)).map(r=>this.ruleView(r));
   const refs=[...new Set([...feature.code,...rules.flatMap(r=>r.code)])];
   return {type:'feature',snapshotId:this.snapshotId,...feature,rules,
    evidence:refs.map(r=>this.evidence(r)),
    checks:[...new Set(rules.flatMap(r=>r.checkIds))].map(id=>this.checkView(id)),
    symbols:this.index.symbols.filter(s=>refs.some(r=>r===`${s.file}#${s.name}`||r===s.file)).slice(0,100),
    coverage:{goals:feature.goals.length?'declared':'unknown',behavior:feature.behavior.length?'declared':'unknown',architecture:feature.architecture.length?'declared':'unknown',patterns:feature.patterns.length?'declared':'unknown',style:feature.style.length?'declared':'unknown'},
    nextActions:['intlas_impact','intlas_verify'],origin:'.intlas/project.json'};
  }
  const check=this.manifest.checks.find(c=>c.id===id);if(check)return {type:'check',...this.checkView(id),refs:check.refs};
  const rule=this.manifest.rules.find(r=>r.id===id);if(rule)return {type:'rule',snapshotId:this.snapshotId,...this.ruleView(rule)};
  const symbol=this.index.symbols.find(s=>s.id===id);if(symbol)return {type:'symbol',snapshotId:this.snapshotId,...symbol,edges:this.index.edges.filter(e=>e.from===id||e.to===id).slice(0,100),relatedRules:this.manifest.rules.filter(r=>r.code.some(ref=>ref.split('#')[0]===symbol.file)).map(r=>({id:r.id,title:r.title})),evidence:this.evidence(`${symbol.file}#${symbol.name}`)};
  throw new IntlasError('OBJECT_NOT_FOUND',`Object ${id} not found. Use intlas_search or intlas_overview.`);
 }
 search(query:string,limit=20){
  this.ensure();const q=query.toLocaleLowerCase();limit=Math.max(1,Math.min(limit,50));
  const results=[...this.manifest.features.map(f=>({id:f.id,title:f.title,type:'feature',description:f.description})),...this.manifest.rules.map(r=>({id:r.id,title:r.title,type:'rule',description:r.statement})),...this.index.symbols.map(s=>({id:s.id,title:s.name,type:'symbol',description:s.file}))].filter(x=>`${x.id} ${x.title} ${x.description}`.toLocaleLowerCase().includes(q));
  return {snapshotId:this.snapshotId,results:results.slice(0,limit),total:results.length,truncated:results.length>limit};
 }
 impact(files:string[]=[]){
  this.ensure();const requested=files.length?files:this.changedFiles();
  const initial=requested.map(f=>f.replace(/^symbol:/,'').replace(/^file:/,'').split('#')[0]);
  for(const f of initial)safePath(this.root,f);
  const impacted=new Set(initial);const paths:{file:string;via:string;relation:string}[]=[];
  let grew=true;while(grew){grew=false;for(const e of [...this.index.edges,...this.previousEdges].filter(e=>e.relation==='imports')){const from=e.from.slice(5),to=e.to.slice(5);if(impacted.has(to)&&!impacted.has(from)){impacted.add(from);paths.push({file:from,via:to,relation:'imports'});grew=true;}}}
  const rules=this.manifest.rules.filter(r=>{const refs=[...r.sources,...r.code,...r.checkIds.flatMap(id=>this.manifest.checks.find(c=>c.id===id)?.refs??[])];return refs.some(ref=>impacted.has(ref.split('#')[0]));}).map(r=>this.ruleView(r));
  const features=this.manifest.features.filter(f=>[...f.code,...f.patterns.flatMap(p=>p.refs),...f.style.flatMap(p=>p.refs)].some(r=>impacted.has(r.split('#')[0]))||rules.some(r=>r.featureIds.includes(f.id)));
  return {snapshotId:this.snapshotId,requested:initial,impactedFiles:[...impacted].slice(0,200),impactedFilesTotal:impacted.size,dependencyPaths:paths.slice(0,200),rules,features:features.map(f=>({id:f.id,title:f.title,goals:f.goals,unknowns:f.unknowns})),checks:[...new Set(rules.flatMap(r=>r.checkIds))].map(id=>this.checkView(id)),
   unknowns:[...new Set([...features.flatMap(f=>f.unknowns),...initial.filter(f=>!this.index.files.some(r=>r.path===f)).map(f=>`File ${f} is absent from the current index; previous dependencies of a deleted file may be unknown.`),'The static graph does not guarantee complete coverage of runtime dependencies.'])],truncated:impacted.size>200||paths.length>200,method:'Conservative reverse static imports + declared rule evidence'};
 }
 source(ref:string,startLine?:number,limit=120){
  if(startLine!==undefined&&(!Number.isInteger(startLine)||startLine<1))throw new Error('Invalid line number.');
  if(!Number.isInteger(limit)||limit<1||limit>500)throw new Error('Invalid page size.');
  this.ensure();const e=this.evidence(ref);if(e.status!=='available')throw new IntlasError('EVIDENCE_UNAVAILABLE','The source is missing, excluded, or the symbol could not be resolved.');
  const body=this.index.contents.get(e.file)!;const lines=body.split('\n');const start=Math.max(1,startLine??e.line??1);const end=Math.min(lines.length,start+Math.min(500,Math.max(1,limit))-1,startLine?Infinity:e.endLine??Infinity);
  return {...e,snapshotId:this.snapshotId,startLine:start,endLine:end,nextLine:end<lines.length?end+1:null,totalLines:lines.length,text:lines.slice(start-1,end).join('\n'),truncated:end<lines.length&&(!e.endLine||end<e.endLine)};
 }
 confirmRule(id:string,by:string,expectedSnapshot:string){
  this.ensure();if(expectedSnapshot!==this.snapshotId)throw new IntlasError('SNAPSHOT_CHANGED','The project changed. Refresh the entry before confirming.');
  const rule=this.manifest.rules.find(r=>r.id===id);if(!rule)throw new IntlasError('OBJECT_NOT_FOUND','Rule not found.');
  if(!by.trim()||by.length>200)throw new IntlasError('INVALID_ACTOR','Provide the name of the person confirming.');
  const {fingerprint,evidence}=this.fingerprint(rule);if(evidence.some(e=>e.status!=='available'))throw new IntlasError('MISSING_EVIDENCE','A rule cannot be confirmed while its sources are unavailable.');
  this.confirmations[id]={ruleId:id,fingerprint,by:by.trim(),at:new Date().toISOString()};
  writeJson(this.root,'.intlas/confirmations.json',this.confirmations);return this.ruleView(rule);
 }
 revokeRule(id:string){this.ensure();delete this.confirmations[id];writeJson(this.root,'.intlas/confirmations.json',this.confirmations);return {id,status:'unconfirmed'};}
 saveRule(raw:unknown,expectedSnapshot:string){
  this.ensure();if(this.snapshotId!==expectedSnapshot)throw new IntlasError('SNAPSHOT_CHANGED','Refresh the project before saving.');
  const rule=RuleSchema.parse(raw);const next=ManifestSchema.parse({...this.manifest,rules:[...this.manifest.rules.filter(r=>r.id!==rule.id),rule]});
  for(const ref of [...rule.sources,...rule.code])safePath(this.root,ref);
  writeJson(this.root,'.intlas/project.json',next);this.ensure();return this.ruleView(rule);
 }
 async verify(id:string){
  this.ensure();const check=this.manifest.checks.find(c=>c.id===id);if(!check)throw new IntlasError('CHECK_NOT_FOUND','Check not found.');
  if(!this.allowChecks)throw new IntlasError('CHECKS_DISABLED','Command execution is disabled. Restart with --allow-checks only for a trusted project.');
  if(this.trustedChecks.get(id)!==hash(JSON.stringify(check)))throw new IntlasError('CHECK_APPROVAL_CHANGED','The command changed after startup. Review it and restart the server to authorize it again.');
  if(this.running)throw new IntlasError('CHECK_BUSY','Another check is already running.');
  this.running=true;const snapshotId=this.snapshotId;const started=Date.now();
  try{
   const result=await new Promise<CheckResult>(resolve=>{
    let output='';let timedOut=false;let settled=false;
    const append=(data:Buffer)=>{if(output.length<20000)output+=data.toString().slice(0,20000-output.length);};
    const childEnv:NodeJS.ProcessEnv={...process.env,NO_COLOR:'1'};delete childEnv.NODE_TEST_CONTEXT;
    const child=spawn(check.command[0],check.command.slice(1),{cwd:this.root,shell:false,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe'],env:childEnv});
    const finish=(status:CheckResult['status'],exitCode:number|null,note?:string)=>{if(settled)return;settled=true;clearTimeout(timer);resolve({id,status,snapshotId,at:new Date().toISOString(),durationMs:Date.now()-started,output,exitCode,note});};
    const timer=setTimeout(()=>{timedOut=true;try{if(child.pid&&process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{};finish('timeout',null,'Execution timed out.');},check.timeoutMs);
    child.stdout.on('data',append);child.stderr.on('data',append);
    child.on('error',err=>finish('error',null,err.message));
    child.on('close',code=>finish(timedOut?'timeout':code===0?'pass':'fail',code));
   });
   // Preserve results produced by other local processes before writing this result.
   this.results=this.loadRecords<CheckResult>('.intlas/results.json');this.results[id]=result;writeJson(this.root,'.intlas/results.json',this.results);
   if(this.background)await this.refreshAsync(true);this.ensure();return this.checkView(id);
  }finally{this.running=false;}
 }
}
