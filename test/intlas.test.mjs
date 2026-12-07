import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {Workflow} from '../dist/workflow.js';
import path from 'node:path';
import {Intlas} from '../dist/engine.js';
import {createHttp} from '../dist/http.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {writeSessionFixture} from './support/session-fixture.mjs';
function fixture(t,allowed=false){const root=fs.mkdtempSync(path.join(os.tmpdir(),'intlas-'));writeSessionFixture(root);t.after(async()=>{try{const info=JSON.parse(fs.readFileSync(path.join(root,'.intlas/runtime.json'),'utf8'));process.kill(info.pid,'SIGTERM');await new Promise(r=>setTimeout(r,100));}catch{}fs.rmSync(root,{recursive:true,force:true});});return new Intlas(root,allowed)}
test('AST symbols, imports, impact and source lines',t=>{const a=fixture(t);assert(a.index.symbols.some(s=>s.name==='completeSession'));assert(a.impact(['src/session.ts']).impactedFiles.includes('src/profile.ts'));assert.equal(a.source('src/session.ts#completeSession').startLine,2);assert.equal(a.inspect('sessions').goals.length,2)});
test('confirmation invalidates after code and documentation edits',t=>{const a=fixture(t);a.confirmRule('reward-once','Tester',a.snapshotId);assert.equal(a.inspect('reward-once').status,'confirmed');fs.appendFileSync(path.join(a.root,'docs/product.md'),'\nUpdated');assert.equal(a.inspect('reward-once').status,'stale');a.confirmRule('reward-once','Tester',a.snapshotId);fs.appendFileSync(path.join(a.root,'src/session.ts'),'\n// updated');assert.equal(a.inspect('reward-once').status,'stale')});
test('missing sources block confirmation; optimistic version protects edits',t=>{const a=fixture(t);const old=a.snapshotId;fs.unlinkSync(path.join(a.root,'docs/product.md'));assert.equal(a.inspect('reward-once').status,'missing_evidence');assert.throws(()=>a.confirmRule('reward-once','Tester',old),/changed/);assert.throws(()=>a.confirmRule('reward-once','Tester',a.snapshotId),/unavailable/)});
test('path traversal and symlink excluded',t=>{const a=fixture(t);fs.symlinkSync('/etc/passwd',path.join(a.root,'outside.ts'));assert.throws(()=>a.source('../etc/passwd'));assert.throws(()=>a.source('outside.ts'));assert.throws(()=>a.impact(['../secret.ts']))});
test('checks require opt in; results stale after source edit',async t=>{const disabled=fixture(t);await assert.rejects(disabled.verify('session-tests'),/disabled/);const a=fixture(t,true);assert.equal((await a.verify('session-tests')).status,'pass');fs.appendFileSync(path.join(a.root,'src/session.ts'),'\n// changed');assert.equal(a.overview().checks[0].status,'stale');const p=path.join(a.root,'.intlas/project.json');const m=JSON.parse(fs.readFileSync(p));m.checks[0].command=['node','-e','process.exit(0)'];fs.writeFileSync(p,JSON.stringify(m));await assert.rejects(a.verify('session-tests'),/changed/)});
test('failed checks are not reported as successful',async t=>{const a=fixture(t,true);fs.writeFileSync(path.join(a.root,'tests/session.test.mjs'),'throw new Error("expected failure")');assert.equal((await a.verify('session-tests')).status,'fail')});
test('private project transport requires a token and exposes no web interface',async t=>{
 const w=new Workflow(fixture(t));
 const token='test-token';
 const server=createHttp(w,token,()=>{});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));w.close();});
 const base='http://127.0.0.1:'+server.address().port;
 const headers={'X-Intlas-Token':token};
 assert.equal((await fetch(base+'/health')).status,403);
 assert.equal((await fetch(base+'/rpc',{method:'POST',headers:{...headers,Origin:base}})).status,403);
 assert.equal((await fetch(base+'/',{headers})).status,404);
 assert.equal((await fetch(base+'/api/overview',{headers})).status,404);
 const health=await (await fetch(base+'/health',{headers})).json();
 assert.equal(health.root,w.intlas.root);assert(!('token' in health));
});
test('MCP stdio handshake, tool discovery and real inspection',async t=>{const a=fixture(t);const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/cli.js'),'mcp','--project',a.root],stderr:'pipe'});const client=new Client({name:'intlas-test',version:'1.0'});t.after(async()=>{await client.close();try{const info=JSON.parse(fs.readFileSync(path.join(a.root,'.intlas/runtime.json'),'utf8'));process.kill(info.pid,'SIGTERM');}catch{}});await client.connect(transport);const listed=await client.listTools();assert.equal(listed.tools.length,16);const page=await client.callTool({name:'intlas_methods',arguments:{query:'completeSession',limit:1}});assert.equal(JSON.parse(page.content[0].text).methods[0].name,'completeSession');assert(!listed.tools.some(t=>t.name.includes('confirm')));const r=await client.callTool({name:'intlas_inspect',arguments:{id:'sessions'}});assert.equal(r.isError,undefined);assert.equal(JSON.parse(r.content[0].text).id,'sessions');const disabled=await client.callTool({name:'intlas_verify',arguments:{id:'session-tests'}});assert.equal(disabled.isError,true)});
test('two MCP clients share runtime and scan state',async t=>{
 const a=fixture(t);const clients=[];
 async function connect(name){const c=new Client({name,version:'1'});clients.push(c);await c.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/cli.js'),'mcp','--project',a.root],stderr:'pipe'}));return c;}
 t.after(async()=>{await Promise.all(clients.map(c=>c.close()));});
 const [one,two]=await Promise.all([connect('one'),connect('two')]);
 const call=async(c,name,args={})=>{const r=await c.callTool({name,arguments:args});assert(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);};
 const s=await call(one,'intlas_scan',{action:'start',consent:true});const status=await call(two,'intlas_status');assert.equal(status.scan.id,s.id);assert(!('webUrl' in status));assert(one.getInstructions().includes('intlas_status'));assert((await two.listPrompts()).prompts.some(p=>p.name==='intlas-onboarding'));
});
test('user can confirm an entry through MCP with explicit approval and current revision',async t=>{
 const a=fixture(t);const client=new Client({name:'user-review-test',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/cli.js'),'mcp','--project',a.root],stderr:'pipe'}));
 t.after(async()=>{await client.close();try{const info=JSON.parse(fs.readFileSync(path.join(a.root,'.intlas/runtime.json'),'utf8'));process.kill(info.pid,'SIGTERM');}catch{}});
 const call=(name,args)=>client.callTool({name,arguments:args});
 const status=JSON.parse((await call('intlas_status',{})).content[0].text);
 a.ensure();
 const entry=a.manifest.entries.find(e=>e.id==='entry:sessions:code:0');
 const bad=await call('intlas_user_edit_entry',{action:'confirm',revision:status.revision,entry,userApproved:false});assert.equal(bad.isError,true);
 const good=await call('intlas_user_edit_entry',{action:'confirm',revision:status.revision,entry,userApproved:true});assert.equal(good.isError,undefined,good.content[0].text);
 const fresh=JSON.parse((await call('intlas_inspect',{id:entry.id})).content[0].text);assert.equal(fresh.review,'confirmed');
 const conflict=await call('intlas_user_edit_entry',{action:'confirm',revision:status.revision,entry,userApproved:true});assert.equal(conflict.isError,true);
});
test('agent proposals can be discovered, inspected and reviewed through MCP',async t=>{
 const a=fixture(t);
 const client=new Client({name:'proposal-review',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('dist/cli.js'),'mcp','--project',a.root],stderr:'pipe'}));
 t.after(()=>client.close());
 const call=async(name,args={})=>{
  const result=await client.callTool({name,arguments:args});
  assert(!result.isError,result.content[0].text);
  return JSON.parse(result.content[0].text);
 };
 const {revision}=await call('intlas_status');
 const p=await call('intlas_model_propose',{requestId:'review-1',revision,reason:'Document a rule',entries:[{id:'review-rule',title:'Persist progress',text:'Save the result.',layer:'rules',refs:['docs/product.md']}]});
 assert((await call('intlas_overview')).proposals.some(x=>x.id===p.id));
 assert.equal((await call('intlas_inspect',{id:p.id})).proposal.entries[0].id,'review-rule');
 const args={action:'accept',proposalId:p.id,revision};
 assert((await client.callTool({name:'intlas_review_proposal',arguments:args})).isError);
 await call('intlas_review_proposal',{...args,userApproved:true});
 assert.equal((await call('intlas_inspect',{id:'review-rule'})).review,'draft');
});
