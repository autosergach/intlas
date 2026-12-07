import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import ignore from 'ignore';
import { IntlasError, type FileRecord } from './model.js';
export const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const allowed=new Set(['.ts','.tsx','.mts','.cts','.md','.mdx','.json','.css','.scss','.sass','.less','.js','.jsx','.mjs','.cjs','.py','.go','.rs','.java','.kt','.swift','.yaml','.yml','.toml','.txt','.sql','.html','.vue','.svelte']);
const excluded=new Set(['node_modules','.git','.intlas','dist','build','coverage','.next','vendor']);
const sensitive=/(^|\/)(\.env(?:\..*)?|.*(?:secret|credential|private[-_]?key).*)$/i;
// Allow only standard workflow definitions below the hidden GitHub directory.
const workflowFile = (file:string) => /^\.github\/workflows\/[^./][^/]*\.ya?ml$/i.test(file);
const workflowDirectory = (file:string) => file === '.github' || file === '.github/workflows';
export function safePath(root:string,ref:string,config=false):string {
  const rel=ref.split('#')[0];
  if(!rel||rel.includes('\0')||path.isAbsolute(rel)||rel.split(/[\\/]/).includes('..'))throw new IntlasError('UNSAFE_PATH','A relative path inside the project is required.');
  const parts=rel.split(/[\\/]/);
  if(parts.some((p,i)=>p.startsWith('.')&&!(config&&p==='.intlas')&&!(i===0&&(workflowFile(rel)||workflowDirectory(rel))))||sensitive.test(rel))throw new IntlasError('EXCLUDED_PATH','Hidden files and files that may contain secrets are excluded.');
  let current=root;
  for(const p of parts){current=path.join(current,p);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new IntlasError('SYMLINK_EXCLUDED','Symbolic links are excluded.');}
  const abs=path.resolve(root,rel);
  if(!abs.startsWith(root+path.sep))throw new IntlasError('UNSAFE_PATH','Path is outside the project.');
  return abs;
}
export function readSafe(root:string,ref:string,config=false):string {
  const abs=safePath(root,ref,config);
  if(!fs.existsSync(abs))throw new IntlasError('FILE_NOT_FOUND',`File not found: ${ref.split('#')[0]}`);
  const stat=fs.statSync(abs);
  if(!stat.isFile()||stat.size>(config?16:1)*1024*1024)throw new IntlasError('FILE_TOO_LARGE','Only text files up to 1 MB can be read.');
  const body=fs.readFileSync(abs,'utf8');
  if(body.includes('\0'))throw new IntlasError('BINARY_FILE','Binary files are not supported.');
  return body;
}
export function scan(root:string):{files:FileRecord[];contents:Map<string,string>;excludedCount:number;warnings:string[];exclusions:{path:string;reason:string}[]} {
  const ig=ignore();const gitignore=path.join(root,'.gitignore');
  if(fs.existsSync(gitignore)&&!fs.lstatSync(gitignore).isSymbolicLink()&&fs.statSync(gitignore).size<1024*1024)ig.add(fs.readFileSync(gitignore,'utf8'));
  let settings:{include?:string[];exclude?:string[]}={};
  try{const settingsFile=safePath(root,'.intlas/settings.json',true);if(fs.existsSync(settingsFile)){const raw=JSON.parse(readSafe(root,'.intlas/settings.json',true));if(raw.include!==undefined&&(!Array.isArray(raw.include)||raw.include.some((p:unknown)=>typeof p!=='string')))throw new Error('include must be a list of paths');if(raw.exclude!==undefined&&(!Array.isArray(raw.exclude)||raw.exclude.some((p:unknown)=>typeof p!=='string')))throw new Error('exclude must be a list of paths');settings=raw;for(const p of [...settings.include??[],...settings.exclude??[]])safePath(root,p);}}catch(e){throw new IntlasError('INVALID_SETTINGS',e instanceof Error?e.message:'Invalid settings');}
  const within=(rel:string,p:string)=>rel===p||rel.startsWith(p+'/');
  const files:FileRecord[]=[];const contents=new Map<string,string>();let totalBytes=0;let excludedCount=0;const warnings:string[]=[];const exclusions:{path:string;reason:string}[]=[];const omit=(file:string,reason:string)=>{excludedCount++;if(exclusions.length<100)exclusions.push({path:file,reason});};
  function walk(dir:string,parents:{base:string;matcher:ReturnType<typeof ignore>}[]=[]){
    const local=path.join(dir,'.gitignore');let rules=parents;
    if(dir!==root&&fs.existsSync(local)&&!fs.lstatSync(local).isSymbolicLink()&&fs.statSync(local).size<1024*1024)rules=[...parents,{base:dir,matcher:ignore().add(fs.readFileSync(local,'utf8'))}];
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const abs=path.join(dir,entry.name);const rel=path.relative(root,abs).split(path.sep).join('/');
      if(settings.exclude?.some(p=>within(rel,p))||entry.isSymbolicLink()||(rel.startsWith('.github/')||rel==='.github' ? !(entry.isDirectory()?workflowDirectory(rel):workflowFile(rel)) : entry.name.startsWith('.'))||excluded.has(entry.name)||sensitive.test(rel)||ig.ignores(rel+(entry.isDirectory()?'/':''))||rules.some(r=>r.matcher.ignores(path.relative(r.base,abs).split(path.sep).join('/')+(entry.isDirectory()?'/':'')))){omit(rel,'Excluded by settings, gitignore, or access protection');continue;}
      if(entry.isDirectory()){walk(abs,rules);continue;}
      if(!entry.isFile()||!allowed.has(path.extname(entry.name))){omit(rel,'Unsupported format');continue;}
      if(settings.include?.length&&!settings.include.some(p=>within(rel,p))){omit(rel,'Outside the selected scope');continue;}
      if(files.length>=3000){excludedCount++;if(!warnings.includes('Partial coverage: 3,000-file limit.'))warnings.push('Partial coverage: 3,000-file limit.');continue;}
      try{const body=readSafe(root,rel);const bytes=Buffer.byteLength(body);if(totalBytes+bytes>20*1024*1024){excludedCount++;if(!warnings.includes('Partial coverage: 20 MB limit.'))warnings.push('Partial coverage: 20 MB limit.');continue;}totalBytes+=bytes;files.push({path:rel,hash:hash(body),bytes,kind:/\.[cm]?[jt]sx?$/.test(rel)?'code':/\.mdx?$/.test(rel)?'document':'config'});contents.set(rel,body);}
      catch(e){if(e instanceof IntlasError&&e.code==='PROJECT_TOO_LARGE')throw e;excludedCount++;warnings.push(`${rel}: ${e instanceof Error?e.message:'excluded'}`);}
    }
  }
  walk(root);return {files,contents,excludedCount,warnings,exclusions};
}
export function writeJson(root:string,rel:string,data:unknown){
  const abs=safePath(root,rel,true);fs.mkdirSync(path.dirname(abs),{recursive:true});
  const tmp=abs+'.'+process.pid+'.'+Math.random().toString(16).slice(2)+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,abs);
}
