import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {connectRuntime,remoteCall} from './runtime.js';
import {Instructions} from './workflow.js';

export const ProjectInstructions=`Intlas is connected globally, without a fixed workspace. When the user asks to use Intlas in a project, For a task, call intlas_task_context directly with projectPath set to the absolute current workspace root. For onboarding, call intlas_activate_project. Never use the MCP process cwd or a previously used project as a guess. If the workspace is unknown or ambiguous, ask the user. Use the returned projectId on EVERY subsequent project tool call. Different chats may use different projects concurrently.
Activation creates the project model and a basic file index, but does not authorize semantic scanning. If the user explicitly requested scanning, that request is consent; otherwise offer scanning and wait. Do not require the user to edit MCP settings or AGENTS.md for each project.
${Instructions}`;

type Project={id:string;root:string;name:string};
export class ProjectRegistry{
 readonly directory:string;
 constructor(home=process.env.INTLAS_HOME??path.join(os.homedir(),'.intlas')){this.directory=path.join(home,'projects');}
 private id(root:string){return createHash('sha256').update(root).digest('hex');}
 list():Project[]{
  if(!fs.existsSync(this.directory))return [];
  return fs.readdirSync(this.directory).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).flatMap(file=>{
   try{const p=JSON.parse(fs.readFileSync(path.join(this.directory,file),'utf8'));return typeof p.root==='string'&&path.isAbsolute(p.root)&&p.id===this.id(p.root)&&file===p.id+'.json'&&typeof p.name==='string'?[p as Project]:[];}catch{return [];}
  }).sort((a,b)=>a.root.localeCompare(b.root));
 }
 forget(projectPath:string){
  if(!path.isAbsolute(projectPath))throw new Error('An absolute project path is required.');
  const root=fs.existsSync(projectPath)?fs.realpathSync(projectPath):path.resolve(projectPath);
  const project=this.list().find(p=>p.root===root);
  if(!project)throw new Error('Project is not registered.');
  fs.unlinkSync(path.join(this.directory,project.id+'.json'));
  return project;
 }
 private async register(projectPath:string){
  if(typeof projectPath!=='string'||!path.isAbsolute(projectPath))throw new Error('The current project absolute path from the agent context is required.');
  const root=fs.realpathSync(projectPath);
  if(!fs.statSync(root).isDirectory())throw new Error('The project path must point to a directory.');
  const project={id:this.id(root),root,name:path.basename(root)};
  const info=await connectRuntime(root);
  fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
  const temp=path.join(this.directory,project.id+'.'+randomUUID()+'.tmp');
  try{fs.writeFileSync(temp,JSON.stringify(project),{mode:0o600});fs.renameSync(temp,path.join(this.directory,project.id+'.json'));}finally{fs.rmSync(temp,{force:true});}
  return {project,info};
 }
 async activate(projectPath:string){
  const {project,info}=await this.register(projectPath);
  return {projectId:project.id,root:project.root,name:project.name,status:await remoteCall(info,'intlas_status',{})};
 }
 async open(projectId:string){
  const p=this.list().find(p=>p.id===projectId);
  if(!p)throw new Error('Project is not active. Call intlas_activate_project for the current directory.');
  // A moved/replaced path must be explicitly activated again, not silently rerouted.
  if(fs.realpathSync(p.root)!==p.root)throw new Error('The project path has changed. Activate the project again.');
  return connectRuntime(p.root);
 }
 async call(name:string,input:unknown){
  const args=input as Record<string,unknown>;
  if(name==='intlas_activate_project')return this.activate(args.projectPath as string);
  if(name==='intlas_task_context'&&args.projectPath!==undefined){
   if(args.projectId!==undefined)throw new Error('Supply either projectPath or projectId.');
   const {projectPath,...rest}=args;
   const {project,info}=await this.register(projectPath as string);
   const brief=await remoteCall(info,name,rest);
   return {...brief,projectId:project.id};
  }
  if(typeof args.projectId!=='string')throw new Error('The projectId returned by intlas_activate_project is required.');
  const {projectId,...rest}=args;
  return remoteCall(await this.open(projectId),name,rest);
 }
}
