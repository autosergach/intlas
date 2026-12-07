import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Intlas} from '../dist/engine.js';
import {Workflow} from '../dist/workflow.js';
import {Layers} from '../dist/model.js';
import {writeSessionFixture} from './support/session-fixture.mjs';

function fixture(t, legacy = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'intlas-workflow-'));
  if (legacy) {
    writeSessionFixture(root);
  } else {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/main.ts'), 'export const value = 1;\n');
    fs.writeFileSync(path.join(root, 'README.md'), '# Product\nKeeps a value.\n');
  }
  const workflow = new Workflow(new Intlas(root));
  t.after(() => {
    if (workflow.store.db.isOpen) workflow.close();
    fs.rmSync(root, {recursive: true, force: true});
  });
  return workflow;
}
function entry(w,extra={}){return {id:'e-one',layer:'goals',title:'Product purpose',text:'Keeps a value.',refs:['README.md'],basis:'fact',...extra};}
test('migration is backed up, stable and preserves all eight layers',t=>{const w=fixture(t,true);assert.equal(w.intlas.manifest.schemaVersion,2);assert(fs.existsSync(path.join(w.intlas.root,'.intlas/project.v1.backup.json')));assert.deepEqual(new Set(w.entries().map(e=>e.layer)),new Set(Layers));const rev=w.revision();w.close();const again=new Workflow(new Intlas(w.intlas.root));assert.equal(again.revision(),rev);again.close();});
test('consent, decline persistence, resume and cancellation',t=>{const w=fixture(t);assert(w.status().onboarding.offer);assert.throws(()=>w.scan('start'),/consent/);w.scan('decline');assert.equal(w.status().onboarding.offer,null);w.scan('reset');const s=w.scan('start',undefined,true);assert.equal(w.scan('start',undefined,true).id,s.id);w.scan('pause',s.id);assert.equal(w.next(s.id).state,'paused');w.scan('resume',s.id);assert(w.next(s.id).job);w.scan('cancel',s.id);assert.throws(()=>w.scan('resume',s.id));});
test('single-pass jobs publish drafts immediately and require eight linked layers at synthesis',t=>{
 const w=fixture(t);const s=w.scan('start',undefined,true,[],'detailed');assert.equal(s.total,2);
 const n=w.next(s.id);assert.equal(n.job.phase,'files');
 const findings=Layers.map((layer,i)=>entry(w,{id:'layer-'+layer,layer,links:['layer-'+Layers[(i+1)%8]]}));
 const input={scanId:s.id,jobId:n.job.id,assignmentId:n.job.assignmentId,requestId:'submit',entries:findings,fileReviews:n.job.files.map(path=>({path,summary:'Inspected source content and role.'})),notes:'Findings'};
 const result=w.submit(input);assert.equal(w.submit(input).proposalId,result.proposalId);assert.throws(()=>w.submit({...input,notes:'different'}),/request key/);
 assert.equal(w.entries().length,8);assert(w.entries().every(e=>e.review==='draft'));assert.equal(w.status().scan.reviewedFiles,2);
 const final=w.next(s.id).job;assert.equal(final.phase,'synthesis');w.submit({scanId:s.id,jobId:final.id,assignmentId:final.assignmentId,requestId:'final',notes:'Reconciled all layers and links.'});
 assert.equal(w.status().scan.state,'completed');assert.equal(w.status().changedFiles.length,0);
});
test('source edit invalidates in-flight scan and stale proposal',t=>{const w=fixture(t);const s=w.scan('start',undefined,true);const j=w.next(s.id).job;fs.appendFileSync(path.join(w.intlas.root,'README.md'),'\nChanged');assert.throws(()=>w.submit({scanId:s.id,jobId:j.id,assignmentId:j.assignmentId,requestId:'stale',entries:[],notes:'read'}),/SOURCES_CHANGED/);const p=w.propose({requestId:'p',revision:w.revision(),entries:[entry(w)],reason:'test'});fs.appendFileSync(path.join(w.intlas.root,'README.md'),'\nAgain');assert.throws(()=>w.reviewProposal(p.id,'accept',w.revision()),/SOURCES_CHANGED/);});
test('human edits win; concurrent proposal conflicts and revisions reject',t=>{const w=fixture(t);w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w)});const rev=w.revision();const p=w.propose({requestId:'p',revision:rev,entries:[entry(w,{text:'Agent version'})],reason:'test'});w.edit({kind:'entry',action:'save',revision:rev,value:entry(w,{text:'Human version'})});assert.throws(()=>w.reviewProposal(p.id,'accept',w.revision()),/CONFLICT/);assert.equal(w.entries()[0].text,'Human version');assert.throws(()=>w.edit({kind:'entry',action:'save',revision:rev,value:entry(w)}),/REVISION_CONFLICT/);});
test('layer evidence follows transitive dependencies and old deleted edges',t=>{const w=fixture(t);fs.writeFileSync(path.join(w.intlas.root,'src/main.ts'),"import { reward } from './reward.js'; export const value = reward;\n");fs.writeFileSync(path.join(w.intlas.root,'src/reward.ts'),'export const reward=100;');w.intlas.ensure();w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{refs:['src/main.ts']})});assert.equal(w.entries()[0].freshness,'current');fs.writeFileSync(path.join(w.intlas.root,'src/reward.ts'),'export const reward=999;');assert.equal(w.entries()[0].freshness,'stale');w.refreshIndex();fs.unlinkSync(path.join(w.intlas.root,'src/reward.ts'));assert(w.impact(['src/reward.ts']).impactedFiles.includes('src/main.ts'));});
test('optional review accepts zero or more layers and reports changed files',t=>{const w=fixture(t);const task=w.taskContext('Change value');fs.appendFileSync(path.join(w.intlas.root,'src/main.ts'),'\n// Changed');assert(w.taskReview({taskId:task.id}).changedFiles.includes('src/main.ts'));const result=w.taskReview({taskId:task.id,layers:Layers.map(layer=>({layer,applicability:'unknown',reason:'Missing evidence'}))});assert.equal(result.state,'needs_attention');assert(result.changedFiles.includes('src/main.ts'));});
test('source pagination, nested ignore, missing links and duplicate IDs',t=>{const w=fixture(t);fs.writeFileSync(path.join(w.intlas.root,'src/long.ts'),Array.from({length:700},(_,i)=>'// '+i).join('\n'));fs.writeFileSync(path.join(w.intlas.root,'src/.gitignore'),'ignored.ts\n');fs.writeFileSync(path.join(w.intlas.root,'src/ignored.ts'),'export const hidden=1;');w.intlas.ensure();assert(!w.intlas.index.files.some(f=>f.path==='src/ignored.ts'));const first=w.intlas.source('src/long.ts');assert.equal(first.nextLine,121);assert.equal(w.intlas.source('src/long.ts',first.nextLine).startLine,121);assert.throws(()=>w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{links:['absent']})}),/Unknown link/);});
test('history restore retains record but drops human confirmations',t=>{const w=fixture(t);w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w)});w.edit({kind:'entry',action:'confirm',revision:w.revision(),value:w.entries()[0]});w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{text:'Changed'})});const history=w.store.histories()[0];w.restore(Number(history.seq),w.revision());assert.equal(w.entries()[0].text,'Keeps a value.');assert.equal(w.entries()[0].review,'draft');assert(w.export().state.records.length);});
test('pending feature is available to later layer proposals',t=>{const w=fixture(t);w.propose({requestId:'feature',revision:w.revision(),reason:'discover',features:[{id:'product',title:'Product'}],entries:[entry(w,{featureIds:['product']})]});const later=w.propose({requestId:'later',revision:w.revision(),reason:'behavior',entries:[entry(w,{id:'later-entry',layer:'behavior',featureIds:['product']})]});assert.equal(later.features[0].id,'product');w.reviewProposal(later.id,'accept',w.revision());assert(w.intlas.manifest.features.some(f=>f.id==='product'));});
test('backup restores pending work and creates recovery copy',t=>{const w=fixture(t);const s=w.scan('start',undefined,true);const backup=w.export();w.scan('cancel',s.id);w.restoreBackup(backup,w.revision());assert.equal(w.status().scan.state,'running');assert(fs.existsSync(path.join(w.intlas.root,'.intlas/pre-restore.backup.json')));});
test('rename proposals preserve content and require review',t=>{const w=fixture(t);w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w)});w.refreshIndex();fs.renameSync(path.join(w.intlas.root,'README.md'),path.join(w.intlas.root,'PRODUCT.md'));w.refreshIndex();assert.equal(w.entries()[0].freshness,'missing_source');const p=w.proposeRename('README.md','PRODUCT.md',w.revision());w.reviewProposal(p.id,'accept',w.revision());assert.deepEqual(w.entries()[0].refs,['PRODUCT.md']);assert.equal(w.entries()[0].review,'draft');});
test('scope excludes files and assignment token rejects old result',t=>{const w=fixture(t);w.saveSettings({include:['src'],exclude:[]});w.intlas.ensure();assert.deepEqual(w.intlas.index.files.map(f=>f.path),['src/main.ts']);const s=w.scan('start',undefined,true);const old=w.next(s.id).job;fs.appendFileSync(path.join(w.intlas.root,'src/main.ts'),'\n// change');const fresh=w.next(s.id).job;assert.notEqual(old.assignmentId,fresh.assignmentId);assert.throws(()=>w.submit({scanId:s.id,jobId:old.id,assignmentId:old.assignmentId,requestId:'old',entries:[],notes:'old'}),/SOURCES_CHANGED/);});
test('paused scan and proposal survive reopening SQLite',t=>{const w=fixture(t);const s=w.scan('start',undefined,true);const j=w.next(s.id).job;w.submit({scanId:s.id,jobId:j.id,assignmentId:j.assignmentId,requestId:'persist',entries:[entry(w)],fileReviews:j.files.map(path=>({path,summary:'Inspected source content.'})),notes:'read'});w.scan('pause',s.id);w.close();const again=new Workflow(new Intlas(w.intlas.root));assert.equal(again.status().scan.state,'paused');assert.equal(again.store.all('proposal').length,1);again.scan('resume',s.id);assert.equal(again.next(s.id).completed,1);again.close();});
test('broken disposable index is rebuilt without removing scan work',t=>{const w=fixture(t);w.scan('start',undefined,true);w.store.db.prepare('UPDATE records SET value=? WHERE kind=? AND id=?').run('{bad','index','current');w.store.remove('index','signature');w.refreshIndex();assert(w.store.get('index','current').files.length);assert.equal(w.store.all('scan').length,1);});
test('legacy cross-category ID collision migrates without ambiguous inspect',t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'intlas-collision-'));fs.mkdirSync(path.join(root,'.intlas'));fs.writeFileSync(path.join(root,'README.md'),'rule');fs.writeFileSync(path.join(root,'.intlas/project.json'),JSON.stringify({schemaVersion:1,name:'Collision',features:[{id:'same',title:'Feature'}],rules:[{id:'same',title:'Rule',statement:'Rule',sources:['README.md'],featureIds:['same']}],checks:[]}));const w=new Workflow(new Intlas(root));t.after(()=>{w.close();fs.rmSync(root,{recursive:true,force:true});});assert.equal(w.intlas.manifest.rules[0].id,'rules-same');assert.equal(w.inspect('rules-same').type,'rule');assert.equal(w.inspect('same').type,'feature');});
test('deleting linked records is blocked and external edits conflict',t=>{const w=fixture(t);w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w)});w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{id:'linked',links:['e-one']})});assert.throws(()=>w.edit({kind:'entry',action:'delete',id:'e-one',revision:w.revision()}),/in use/);const revision=w.revision();const file=path.join(w.intlas.root,'.intlas/project.json');const m=JSON.parse(fs.readFileSync(file));m.description='External change';fs.writeFileSync(file,JSON.stringify(m));assert.throws(()=>w.edit({kind:'entry',action:'save',revision,value:entry(w)}),/REVISION_CONFLICT/);});
test('oversized source reports partial coverage instead of hiding failure',t=>{const w=fixture(t);fs.writeFileSync(path.join(w.intlas.root,'large.md'),'x'.repeat(1024*1024+1));w.intlas.ensure();assert(w.intlas.overview().coverage.warnings.some(s=>s.includes('large.md')));assert(!w.intlas.index.files.some(f=>f.path==='large.md'));});
test('explicit questions and conflicts are reviewed without fabricated facts',t=>{const w=fixture(t);const p=w.propose({requestId:'question',revision:w.revision(),reason:'Missing requirement',entries:[],issues:[{id:'q1',kind:'unknown',title:'Offline behavior',text:'No requirement found.',refs:['README.md']}]});assert.equal(w.intlas.manifest.issues.length,0);w.reviewProposal(p.id,'accept',w.revision());assert.equal(w.inspect('q1').status,'open');w.edit({kind:'issue',action:'save',revision:w.revision(),value:{...w.inspect('q1'),status:'resolved',text:'Owner supplied the requirement.'}});assert.equal(w.inspect('q1').status,'resolved');});
test('invalid backup is rejected before changing model',t=>{const w=fixture(t);const original=w.revision();const backup=w.export();backup.manifest.name='Must not be saved';backup.state.history.push({at:'now',actor:'bad',value:'not json'});assert.throws(()=>w.restoreBackup(backup,original));assert.equal(w.revision(),original);});
test('evidence supports explicit line ranges and rejects invalid spans',t=>{const w=fixture(t);const part=w.intlas.source('README.md#L1-L2');assert.equal(part.startLine,1);assert.equal(part.endLine,2);assert.equal(w.intlas.evidence('README.md#L1-L999').status,'invalid_range');});
test('rule and check editors keep layer entries synchronized',t=>{const w=fixture(t);w.edit({kind:'check',action:'save',revision:w.revision(),value:{id:'test-check',title:'Check',command:['node','--version'],refs:['src/main.ts']}});assert(w.entries().some(e=>e.layer==='checks'&&e.links.includes('test-check')));w.edit({kind:'rule',action:'save',revision:w.revision(),value:{id:'test-rule',title:'Rule',statement:'Original',sources:['README.md'],checkIds:['test-check']}});w.edit({kind:'rule',action:'save',revision:w.revision(),value:{...w.intlas.manifest.rules[0],statement:'Updated'}});assert.equal(w.intlas.manifest.rules[0].statement,'Updated');assert(w.entries().some(e=>e.layer==='rules'&&e.text==='Updated'));});

test('missing inventory reviews, missing layers and unlinked synthesis cannot complete scanning',t=>{
 const w=fixture(t);const s=w.scan('start',undefined,true);const j=w.next(s.id).job;
 const input={scanId:s.id,jobId:j.id,assignmentId:j.assignmentId,requestId:'coverage',entries:[entry(w)],notes:'read'};
 assert.throws(()=>w.submit(input),/COVERAGE_REQUIRED/);
 w.submit({...input,fileReviews:j.files.map(path=>({path,summary:'Structural inspection only.'}))});
 const final=w.next(s.id).job;const submit={scanId:s.id,jobId:final.id,assignmentId:final.assignmentId,requestId:'synthesis',notes:'Synthesis'};
 assert.throws(()=>w.submit(submit),/LAYERS_REQUIRED/);
 assert.throws(()=>w.submit({...submit,entries:Layers.map(layer=>entry(w,{id:layer,layer}))}),/LINKS_REQUIRED/);
 assert.equal(w.status().scan.state,'running');assert.equal(w.status().scan.fullyReadFiles,0);
});
test('source delivery coverage is paginated, hash bound and distinct from inventory reviews',t=>{
 const w=fixture(t);const s=w.scan('start',undefined,true);w.source('README.md',1,1);assert.equal(w.status().scan.fullyReadFiles,0);w.source('README.md',2,500);assert.equal(w.status().scan.fullyReadFiles,1);
 fs.appendFileSync(path.join(w.intlas.root,'README.md'),'Changed');assert.equal(w.status().scan.fullyReadFiles,0);
});
test('partial scan remains partial and human records are not overwritten by scan drafts',t=>{
 const w=fixture(t);w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w)});
 const s=w.scan('start',undefined,true,['README.md']);assert.equal(s.scopeType,'partial');const j=w.next(s.id).job;
 w.submit({scanId:s.id,jobId:j.id,assignmentId:j.assignmentId,requestId:'protected',entries:[entry(w,{text:'Agent change'})],fileReviews:[{path:'README.md',summary:'Read project description.'}],notes:'read'});
 assert.equal(w.entries()[0].text,'Keeps a value.');assert.equal(w.store.all('proposal')[0].state,'pending');
});
test('model-only edits reuse the TypeScript index',t=>{const w=fixture(t);const before=w.intlas.index;w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w)});assert.equal(w.intlas.index,before);});
test('file batching never multiplies source assignments by layer',t=>{const w=fixture(t);for(let i=0;i<43;i++)fs.writeFileSync(path.join(w.intlas.root,'src',`part-${i}.ts`),`export const v${i}=${i};`);w.intlas.ensure();const s=w.scan('start',undefined,true);const stored=w.store.get('scan',s.id);const files=stored.jobs.flatMap(j=>j.files);assert.equal(new Set(files).size,45);assert.equal(files.length,45);assert.equal(stored.jobs.filter(j=>j.phase==='synthesis').length,1);assert.equal(stored.jobs.length,4);});
test('a completed scoped synthesis is labelled partial',t=>{const w=fixture(t);const s=w.scan('start',undefined,true,['README.md']);const j=w.next(s.id).job;w.submit({scanId:s.id,jobId:j.id,assignmentId:j.assignmentId,requestId:'part',fileReviews:[{path:'README.md',summary:'Read the description.'}],entries:Layers.map((layer,i)=>entry(w,{id:'part-'+layer,layer,links:['part-'+Layers[(i+1)%8]]}))});const final=w.next(s.id).job;w.submit({scanId:s.id,jobId:final.id,assignmentId:final.assignmentId,requestId:'part-final',notes:'Scoped synthesis'});assert.equal(w.status().scan.state,'partial');});
test('server-generated status, scan guidance and errors are in English',t=>{
 const w=fixture(t);const status=w.status();assert.match(status.onboarding.offer,/Scan the project/);assert(!/[А-Яа-яЁё]/.test(JSON.stringify(status.limitations)));
 assert.throws(()=>w.scan('start'),/consent/);const scan=w.scan('start',undefined,true);const batch=w.next(scan.id);assert.match(batch.instructions,/inspect all assigned files/i);assert(!/[А-Яа-яЁё]/.test(batch.instructions));
});
test('task context follows reverse links and keeps file hashes inside the project',t=>{
 const w=fixture(t);
 w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{id:'storage',title:'Save progress',layer:'code',refs:['src/main.ts']})});
 w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{id:'rule',title:'Preserve completed work',text:'Keeps a value.',expectationSource:{kind:'documentation',ref:'README.md#L2',quote:'Keeps a value.'},layer:'rules',links:['storage']})});
 const task=w.taskContext('save progress');
 assert.equal(task.rules.find(e=>e.id==='rule').statement,'Keeps a value.');
 assert.deepEqual(task.rules[0].sources,['README.md']);
 assert.deepEqual(task.files,['src/main.ts']);
 assert(task.missing.includes('verification'));
 assert(!('layers' in task));
 assert(!('baseline' in task));
 assert(w.store.get('task',task.id).baseline['src/main.ts']);
});

test('a task in a different language can recover using a feature ID',t=>{
 const w=fixture(t);
 const f={id:'render',title:'Template rendering'};
 const p=w.propose({requestId:'language',revision:w.revision(),reason:'Index rendering',features:[f],entries:[entry(w,{featureIds:[f.id]})]});
 w.reviewProposal(p.id,'accept',w.revision());
 const task=w.taskContext('Поддержи дефис в имени переменной');
 assert.deepEqual(task.rules,[]);
 assert.deepEqual(task.suggestedFeatures,[f]);
 assert.match(task.nextStep,/featureIds/);
 assert.equal(w.taskContext('Поддержи дефис в имени переменной',[f.id]).context[0].id,'e-one');
});

test('one task call resolves scoped architecture constraints and verification from the map',t=>{
 const w=fixture(t);
 const f={id:'runtime',title:'Runtime management'};
 const items=[
  entry(w,{id:'launch',layer:'code',title:'Resume interrupted worker',refs:['src/main.ts'],links:['contract','probe']}),
  entry(w,{id:'contract',layer:'architecture',title:'State ownership',text:'Keeps a value.',expectationSource:{kind:'documentation',ref:'README.md#L2',quote:'Keeps a value.'},refs:['README.md#L2']}),
  entry(w,{id:'probe',layer:'checks',title:'Persistence check',text:'Restart twice and compare state.',refs:['README.md']})
 ].map(e=>({...e,featureIds:[f.id]}));
 const p=w.propose({requestId:'brief',revision:w.revision(),features:[f],entries:items,reason:'Map worker'});
 w.reviewProposal(p.id,'accept',w.revision());
 const brief=w.taskContext('Resume interrupted worker');
 assert.equal(brief.rules[0].statement,'Keeps a value.');
 assert.deepEqual(brief.rules[0].sources,['README.md#L2']);
 assert.deepEqual(brief.files,['src/main.ts']);
 assert.equal(brief.verification[0].method,'Restart twice and compare state.');
 assert.deepEqual(brief.missing,[]);
});

test('workflow YAML can be the working file even when only a check references it',t=>{
 const w=fixture(t), root=w.intlas.root;
 fs.mkdirSync(path.join(root,'.github/workflows'),{recursive:true});
 for(const name of ['ci.yml','credential.yml','.private.yml','readme.txt'])
  fs.writeFileSync(path.join(root,'.github/workflows',name),'name: CI');
 fs.writeFileSync(path.join(root,'.github/internal.yml'),'private');
 w.intlas.ensure();
 const paths=w.intlas.index.files.map(f=>f.path).filter(f=>f.startsWith('.github'));
 assert.deepEqual(paths,['.github/workflows/ci.yml']);
 assert.throws(()=>w.source('.github/internal.yml'));
 w.edit({kind:'entry',action:'save',revision:w.revision(),value:entry(w,{
  layer:'checks',title:'Release checks',refs:['README.md','.github/workflows/ci.yml#L1']
 })});
 const brief=w.taskContext('Release CI checks');
 assert.equal(brief.files[0],'.github/workflows/ci.yml');
 assert.equal(brief.verification[0].id,'e-one');
});

test('auto scan depth uses project size and package boundaries; an explicit choice wins',t=>{
 const w=fixture(t);
 let scan=w.scan('start',undefined,true);
 assert.equal(scan.depth,'compact'); w.scan('cancel',scan.id);
 for(const dir of ['unit-a','unit-b']){
  fs.mkdirSync(path.join(w.intlas.root,dir));fs.writeFileSync(path.join(w.intlas.root,dir,'package.json'),'{}');
 }
 scan=w.scan('start',undefined,true);assert.equal(scan.depth,'detailed');w.scan('cancel',scan.id);
 assert.equal(w.scan('start',undefined,true,[],'compact').depth,'compact');
});
test('compact synthesis records missing tests and keeps evidence for implemented rules',t=>{
 const w=fixture(t),s=w.scan('start',undefined,true),j=w.next(s.id).job;
 const entries=[entry(w,{id:'core',layer:'code',refs:['src/main.ts'],links:['rule']}),entry(w,{id:'rule',layer:'rules'})];
 w.submit({scanId:s.id,jobId:j.id,assignmentId:j.assignmentId,requestId:'core',entries,fileReviews:j.files.map(path=>({path,summary:'Inspected the project sources.'}))});
 const f=w.next(s.id).job;w.submit({scanId:s.id,jobId:f.id,assignmentId:f.assignmentId,requestId:'finish',layerGaps:[{layer:'checks',reason:'No verification method in this fixture.'}]});
 const result=w.status().scan;assert.equal(result.state,'completed');assert.equal(result.layerGaps[0].layer,'checks');
});

test('task shows assertion evidence, proposed checks, unassessed and changed evidence separately',t=>{
 const w=fixture(t),file=path.join(w.intlas.root,'test.js');
 fs.writeFileSync(file,'assert.equal(read(0), 0);\n');
 const rule=entry(w,{layer:'rules',operation:'read',title:'Read limits',expectationSource:{kind:'documentation',ref:'README.md#L2',quote:'Keeps a value.'}});
 const save=value=>w.edit({kind:'entry',action:'save',revision:w.revision(),value});
 const coverage=(description='read at zero')=>{const brief=w.taskContext(description);return brief.rules[0]?.boundaryCoverage??brief.unconfirmedCases[0];};
 save(rule);assert.deepEqual(coverage(),{status:'not_assessed',cases:[]});
 const test={ref:'test.js#L1',assertion:'assert.equal(read(0), 0);'};
 const cases=[{scenario:'zero',expected:'zero',test},{scenario:'below zero',expected:'an error'}];
 save({...rule,boundaryCases:cases});
 assert(coverage().cases.some(c=>c.status==='assertion_found'));
 assert.deepEqual(coverage('read below zero').cases.map(c=>c.status),['to_check']);
 assert.throws(()=>save({...rule,boundaryCases:[{...cases[0],test:{...test,ref:'test.js#L2'}}]}),/Assertion not found/);
 assert.throws(()=>save({...rule,boundaryCases:[{...cases[0],test:{ref:'README.md#L1',assertion:'# Product'}}]}),/Assertion not found/);
 fs.writeFileSync(file,'assert.equal(read(1), 1);\n');
 assert.equal(coverage().cases[0].status,'to_check');
});

test('a pending proposal cannot claim a boundary test that changed after inspection',t=>{
 const w=fixture(t),file=path.join(w.intlas.root,'test.js');
 fs.writeFileSync(file,'assert.equal(read(0), 0);\n');
 const rule=entry(w,{layer:'rules',boundaryCases:[{scenario:'empty input',expected:'zero',
  test:{ref:'test.js#L1',assertion:'assert.equal(read(0), 0);'}}]});
 const p=w.propose({requestId:'test-evidence',revision:w.revision(),entries:[rule],reason:'Record evidence'});
 fs.writeFileSync(file,'// skipped\n');
 assert.throws(()=>w.reviewProposal(p.id,'accept',w.revision()),/Assertion not found|SOURCES_CHANGED/);
 assert.equal(w.entries().length,0);
});

test('operation isolation and provenance survive identical project files',t=>{
 const w=fixture(t),save=value=>w.edit({kind:'entry',action:'save',revision:w.revision(),value});
 for(const operation of ['readKey','readKeys']){
  save(entry(w,{id:operation,layer:'rules',operation,title:'Lookup',text:'Always returns zero.',
   refs:['src/main.ts'],boundaryCases:[{scenario:'missing key',expected:'observed zero'}]}));
 }
 const result=w.taskContext('Fix readKey for missing items');
 assert.equal(result.operation,'readKey');
 assert.deepEqual(result.rules,[]);
 assert.equal(result.unconfirmedCases.length,1);
 assert.equal(result.unconfirmedCases[0].entry,'readKey');
 assert.equal(result.unconfirmedCases[0].cases[0].expected,null);
 assert(!JSON.stringify(result).includes('observed zero'));
 assert.deepEqual(w.taskContext('lookup is wrong').unconfirmedCases,[]);
 assert.deepEqual(w.taskContext('readKey and readKeys').unconfirmedCases,[]);
 assert.equal(w.taskContext('lookup is wrong',[],'readKeys').operation,'readKeys');
 assert.throws(()=>save(entry(w,{id:'bad',layer:'rules',expectationSource:{
  kind:'documentation',ref:'src/main.ts#L1',quote:'export const value = 1;'}})),/citation unavailable/);
});
