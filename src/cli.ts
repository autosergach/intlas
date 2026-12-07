#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {Intlas} from './engine.js';
import {createHttp} from './http.js';
import {startMcp} from './mcp.js';
import {ProjectRegistry} from './projects.js';
import {Workflow} from './workflow.js';
import {connectRuntime,remoteCall,lockRuntime,recordRuntime,runningRuntime} from './runtime.js';
import {version} from './version.js';

const [command='help',...args]=process.argv.slice(2);
const help=`Intlas — project maps for coding agents

  intlas mcp                       Connect your MCP client over stdio
  intlas projects                  List registered projects
  intlas start --project PATH      Start the local project process in the foreground
  intlas status --project PATH     Show status without starting a project process
  intlas stop --project PATH       Stop the local project process
  intlas forget --project PATH --yes   Remove the catalog entry and keep the map
  intlas doctor                    Check the installation
  intlas --version                 Show the version

Use start --allow-checks only for a trusted project.
`;

function projectPath(){
 const index=args.indexOf('--project');
 if(index<0||!args[index+1]||args[index+1].startsWith('--'))throw new Error('Specify --project PATH.');
 return path.resolve(args[index+1]);
}
async function start(root:string,allowChecks:boolean){
 const release=lockRuntime(root);
 if(!release){
  if(command==='daemon')return;
  if(await runningRuntime(root,allowChecks)){console.log('Intlas is already running.');return;}
  throw new Error('The project runtime is starting or its lock is in use.');
 }
 try{
  const intlas=new Intlas(root,allowChecks);
  const workflow=new Workflow(intlas);
  const token=randomBytes(32).toString('hex');
  let closing=false;
  const shutDown=()=>{
   if(closing)return;
   closing=true;
   server.close();
   server.closeAllConnections();
  };
  const server=createHttp(workflow,token,shutDown);
  process.once('SIGTERM',shutDown);
  process.once('SIGINT',shutDown);
  const timer=setInterval(()=>{void intlas.refreshAsync(true).then(()=>workflow.refreshIndex()).catch(e=>console.error(e.message));},5000);
  timer.unref();
  server.once('close',()=>{
   clearInterval(timer);
   workflow.close();
   fs.rmSync(path.join(root,'.intlas/runtime.json'),{force:true});
   release();
  });
  server.once('error',error=>{console.error(error.message);process.exitCode=1;shutDown();});
  server.listen(0,'127.0.0.1',()=>{
   const address=server.address();
   if(address&&typeof address!=='string'){
    try{recordRuntime(root,'http://127.0.0.1:'+address.port,token);}
    catch(error){console.error(error);process.exitCode=1;shutDown();return;}
    console.error('Intlas is running for '+root);
   }
  });
 }catch(error){release();throw error;}
}
async function main(){
 const registry=new ProjectRegistry();
 switch(command){
  case 'help':case '--help':case '-h': console.log(help);return;
  case '--version':case '-v':console.log(version);return;
  case 'doctor':{
   const [major,minor]=process.versions.node.split('.').map(Number);
   if(major<22||(major===22&&minor<18))throw new Error('Node.js 22.18 or newer is required.');
   console.log(`Node.js ${process.versions.node}: OK\nIntlas ${version}: OK\nProject registry: ${registry.directory}`);return;
  }
  case 'projects':{
   const projects=registry.list();
   if(!projects.length)console.log('No registered projects.');
   for(const p of projects)console.log([p.name,p.root,p.id].join('\t'));
   return;
  }
  case 'forget':{
   const root=projectPath();
   if(!args.includes('--yes'))throw new Error('Pass --yes to remove the project from the list.');
   console.log(`Removed ${registry.forget(root).root} from the project list. Project files and map were kept.`);return;
  }
  case 'mcp':{
   if(!args.length){await startMcp((name,input)=>registry.call(name,input),true);return;}
   const info=await connectRuntime(fs.realpathSync(projectPath()),args.includes('--allow-checks'));
   await startMcp((name,input)=>remoteCall(info,name,input));return;
  }
  case 'daemon':case 'start':await start(fs.realpathSync(projectPath()),args.includes('--allow-checks'));return;
  case 'status':case 'stop':{
   const info=await runningRuntime(fs.realpathSync(projectPath()));
   if(!info){console.log('Intlas is stopped.');return;}
   if(command==='status'){console.log(JSON.stringify(await remoteCall(info,'intlas_status',{}),null,2));return;}
   const response=await fetch(info.url+'/stop',{method:'POST',redirect:'error',headers:{'X-Intlas-Token':info.token}});
   if(!response.ok)throw new Error('The runtime did not accept the stop request.');
   console.log('Stopping Intlas.');return;
  }
  default:throw new Error('Unknown command. Run intlas --help.');
 }
}
main().catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exitCode=1;});
