import {execFileSync} from 'node:child_process';
export function gitContext(root:string,base='HEAD'){
 const run=(args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore'],maxBuffer:2*1024*1024});
 try{
  const head=run(['rev-parse','HEAD']).trim();const branch=run(['rev-parse','--abbrev-ref','HEAD']).trim();
  const baseCommit=run(['rev-parse','--verify','--end-of-options',base+'^{commit}']).trim();
  const parts=run(['diff','--name-status','-z','-M',baseCommit,'--']).split('\0');const changes:{status:string;path:string;from?:string}[]=[];
  for(let i=0;i<parts.length&&parts[i];){const status=parts[i++];const first=parts[i++];if(status.startsWith('R')||status.startsWith('C'))changes.push({status,from:first,path:parts[i++]});else changes.push({status,path:first});}
  return {available:true,head,branch,base,baseCommit,changes,untracked:run(['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean)};
 }catch{return {available:false,head:null,branch:null,base,baseCommit:null,changes:[],untracked:[]};}
}
