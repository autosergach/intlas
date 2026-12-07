import {version} from './version.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {toolSchemas,descriptions,type ToolName,dispatch} from './operations.js';
import {Instructions,Workflow} from './workflow.js';
import {Intlas} from './engine.js';
import {z} from 'zod';
import {ProjectInstructions} from './projects.js';
export async function startMcp(target:Intlas|((name:string,args:unknown)=>Promise<unknown>),global=false){
 const workflow=target instanceof Intlas?new Workflow(target):undefined;
 const call=workflow?(name:string,args:unknown)=>dispatch(workflow,name,args):target as (name:string,args:unknown)=>Promise<unknown>;
 const server=new McpServer({name:'intlas',version},{instructions:global?ProjectInstructions:Instructions});
 const schemas:Record<string,z.ZodObject<any>>=global?{
  intlas_activate_project:z.object({projectPath:z.string().min(1).describe('Absolute current workspace root from the agent context. Never guess from server cwd.')}),
  ...Object.fromEntries(Object.entries(toolSchemas).map(([name,schema])=>[name,schema.extend({projectId:z.string().min(1).describe('ID returned by intlas_activate_project for this task workspace.')})]))
 }:toolSchemas;
 if(global)schemas.intlas_task_context=toolSchemas.intlas_task_context.extend({
  projectPath:z.string().optional().describe('Absolute current workspace path. Use this on the first task call.'),
  projectId:z.string().optional().describe('Previously activated workspace ID. Supply either path or ID.')
 });
 for(const name of Object.keys(schemas)){
  const readOnly=['intlas_methods','intlas_status','intlas_overview','intlas_inspect','intlas_search','intlas_source','intlas_impact'].includes(name);
  server.registerTool(name,{description:name==='intlas_activate_project'?'Activate Intlas for the current workspace on user request. Returns projectId and status. Does not start a semantic scan.':descriptions[name as ToolName],inputSchema:schemas[name] as any,annotations:{readOnlyHint:readOnly,destructiveHint:['intlas_verify','intlas_scan','intlas_review_proposal','intlas_user_edit_entry'].includes(name)}},async(args:any)=>{
   try{return {content:[{type:'text' as const,text:JSON.stringify(await call(name,args))}]};}
   catch(e){return {isError:true,content:[{type:'text' as const,text:e instanceof Error?e.message:String(e)}]};}
  });
 }
 server.registerPrompt('intlas-onboarding',{description:'Ask consent and scan this project using the connected agent.'},async()=>({messages:[{role:'user',content:{type:'text',text:global?ProjectInstructions:Instructions}}]}));
 await server.connect(new StdioServerTransport());return server;
}
