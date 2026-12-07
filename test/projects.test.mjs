import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ProjectRegistry} from '../dist/projects.js';

test('global MCP activates on demand and isolates interleaved project tasks across clients',async t=>{
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'intlas-projects-')));
 const home=path.join(base,'home');const cwd=path.join(base,'unrelated');fs.mkdirSync(cwd);
 const roots=['one','two'].map(name=>{const root=path.join(base,name);fs.mkdirSync(root);fs.writeFileSync(path.join(root,'README.md'),'Project '+name);return root;});
 const clients=[];
 t.after(async()=>{await Promise.all(clients.map(c=>c.close()));for(const root of roots){try{process.kill(JSON.parse(fs.readFileSync(path.join(root,'.intlas/runtime.json'))).pid,'SIGTERM');}catch{}}await new Promise(r=>setTimeout(r,300));fs.rmSync(base,{recursive:true,force:true});});
 async function client(){const c=new Client({name:'global-test',version:'1'});clients.push(c);await c.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/cli.js'),'mcp'],cwd,env:{...process.env,INTLAS_HOME:home},stderr:'pipe'}));return c;}
 async function call(c,name,args={}){const r=await c.callTool({name,arguments:args});assert(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);}
 const a=await client();const b=await client();
 assert.equal(fs.existsSync(path.join(cwd,'.intlas')),false);
 assert.equal(fs.existsSync(home),false);
 const tools=(await a.listTools()).tools;assert(tools.some(t=>t.name==='intlas_methods'));assert.equal(tools.length,17);assert(!tools.some(t=>['intlas_refresh','intlas_projects'].includes(t.name)));
 assert(tools.find(t=>t.name==='intlas_status').inputSchema.required.includes('projectId'));
 assert(a.getInstructions().includes('intlas_activate_project'));
 assert((await a.callTool({name:'intlas_status',arguments:{}})).isError);
 assert((await a.callTool({name:'intlas_activate_project',arguments:{projectPath:'.'}})).isError);
 assert((await a.callTool({name:'intlas_activate_project',arguments:{projectPath:path.join(roots[0],'README.md')}})).isError);
 const brief=await call(a,'intlas_task_context',{projectPath:roots[0],description:'Update documentation'});
 assert.deepEqual(brief.missing,['rule','source','file','verification']);
 assert((await a.callTool({name:'intlas_task_context',arguments:{projectPath:roots[1],projectId:brief.projectId,description:'Update'}})).isError);
 const [one,two]=await Promise.all(roots.map((projectPath,i)=>call(i?a:b,'intlas_activate_project',{projectPath})));
 assert.equal(brief.projectId,one.projectId);
 assert.notEqual(one.projectId,two.projectId);assert(!('webUrl' in one));
 assert.equal((await call(b,'intlas_activate_project',{projectPath:roots[0]})).projectId,one.projectId);
 assert.equal((await call(a,'intlas_status',{projectId:one.projectId})).scan,null);
 assert((await a.callTool({name:'intlas_status',arguments:{projectId:'unknown'}})).isError);
 const scan=await call(a,'intlas_scan',{projectId:one.projectId,action:'start',consent:true});
 assert.equal((await call(b,'intlas_status',{projectId:one.projectId})).scan.id,scan.id);
 assert.equal((await call(a,'intlas_status',{projectId:two.projectId})).scan,null);
 assert.equal((await call(a,'intlas_source',{projectId:two.projectId,ref:'README.md'})).text,'Project two');
 assert.equal((await call(b,'intlas_source',{projectId:one.projectId,ref:'README.md'})).text,'Project one');
 assert.equal(new ProjectRegistry(home).list().length,2);
 assert.equal(fs.existsSync(path.join(cwd,'.intlas')),false);
});
