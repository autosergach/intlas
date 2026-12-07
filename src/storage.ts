import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {ManifestSchema,EntrySchema,FeatureSchema,IssueSchema} from './model.js';
import {safePath} from './files.js';

export class Store {
 readonly db:DatabaseSync;
 constructor(root:string){
  const file=safePath(root,'.intlas/state.sqlite',true);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  this.db=new DatabaseSync(file);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(kind,id));
   CREATE TABLE IF NOT EXISTS history (seq INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,actor TEXT NOT NULL,value TEXT NOT NULL);
   PRAGMA user_version=1;`);
 }
 get<T=any>(kind:string,id:string):T|undefined {const r=this.db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id) as {value:string}|undefined;if(!r)return undefined;try{return JSON.parse(r.value);}catch{if(kind==='index'){this.remove(kind,id);return undefined;}throw new Error(`Corrupt working state ${kind}/${id}. Restore a backup; the database file was not deleted.`);}}
 all<T=any>(kind:string):T[]{return (this.db.prepare('SELECT value FROM records WHERE kind=? ORDER BY id').all(kind) as {value:string}[]).map(r=>JSON.parse(r.value));}
 put(kind:string,id:string,value:unknown){this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));}
 remove(kind:string,id:string){this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind,id);}
 transaction<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 history(value:unknown,actor:string){this.db.prepare('INSERT INTO history(at,actor,value) VALUES(?,?,?)').run(new Date().toISOString(),actor,JSON.stringify(value));}
 histories(){return this.db.prepare('SELECT seq,at,actor FROM history ORDER BY seq DESC LIMIT 100').all();}
 historical(seq:number){const r=this.db.prepare('SELECT value FROM history WHERE seq=?').get(seq) as {value:string}|undefined;return r?JSON.parse(r.value):undefined;}
 export(){return {schemaVersion:1,records:this.db.prepare('SELECT * FROM records').all(),history:this.db.prepare('SELECT * FROM history').all()};}
 validateBackup(data:any){
  if(data?.schemaVersion!==1||!Array.isArray(data.records)||!Array.isArray(data.history))throw new Error('Invalid state backup.');
  const ids=new Set<string>();
  for(const r of data.records){
   if(typeof r.kind!=='string'||typeof r.id!=='string'||typeof r.value!=='string'||ids.has(r.kind+'|'+r.id))throw new Error('Invalid state record.');ids.add(r.kind+'|'+r.id);
   const v=JSON.parse(r.value);
   if(r.kind==='scan'&&(!v||!Array.isArray(v.jobs)||!Array.isArray(v.scope)||typeof v.id!=='string'||typeof v.state!=='string'||v.jobs.some((j:any)=>!j||typeof j.id!=='string'||typeof j.layer!=='string'||!Array.isArray(j.files)||j.files.some((f:unknown)=>typeof f!=='string')||!j.hashes)))throw new Error('Invalid scan session.');
   if(r.kind==='proposal'){if(!v||!Array.isArray(v.entries)||!Array.isArray(v.features)||!Array.isArray(v.baseEntries)||typeof v.id!=='string')throw new Error('Invalid proposal.');v.entries.forEach((e:unknown)=>EntrySchema.parse(e));v.features.forEach((f:unknown)=>FeatureSchema.parse(f));(v.issues??[]).forEach((i:unknown)=>IssueSchema.parse(i));}
   if(r.kind==='task'&&(!v||typeof v.id!=='string'||!Array.isArray(v.layers)||!v.baseline))throw new Error('Invalid task.');
  }
  for(const h of data.history){if(typeof h.value!=='string'||typeof h.at!=='string'||typeof h.actor!=='string')throw new Error('Invalid history.');ManifestSchema.parse(JSON.parse(h.value));}
 }
 import(data:any){
  this.validateBackup(data);
  if(data?.schemaVersion!==1||!Array.isArray(data.records)||!Array.isArray(data.history))throw new Error('Invalid state backup.');
  const permitted=new Set(['scan','scan-meta','proposal','task','onboarding','request']);
  for(const r of data.records){if(typeof r.kind!=='string'||typeof r.id!=='string'||typeof r.value!=='string')throw new Error('Invalid record.');JSON.parse(r.value);}
  this.transaction(()=>{
   this.db.exec('DELETE FROM records');
   for(const r of data.records)if(permitted.has(r.kind))this.db.prepare('INSERT INTO records VALUES(?,?,?)').run(r.kind,r.id,r.value);
   for(const h of data.history){if(typeof h.value!=='string'||typeof h.at!=='string'||typeof h.actor!=='string')throw new Error('Invalid history.');JSON.parse(h.value);this.db.prepare('INSERT INTO history(at,actor,value) VALUES(?,?,?)').run(h.at,'import:'+h.actor,h.value);}
  });
 }
 close(){this.db.close();}
}
