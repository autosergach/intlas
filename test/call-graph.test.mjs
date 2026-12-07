import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {indexProject} from '../dist/indexer.js';
import {callContext} from '../dist/call-graph.js';

test('indexes JS and TS without a semantic map and follows resolved calls across files',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'intlas-methods-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'api.ts'),"import {Store} from './store.js';\nexport function render() { const instance = new Store(); return instance.open() }");
  fs.writeFileSync(path.join(dir,'store.js'),[
    'export class Store {',' constructor() {}',' get value() { return 7 }',' set value(v) {}',
    ' open() { return this.value }',' submit = () => this.open()','}',
    'Store.prototype.extra = function () { return 9 }',
    ...Array.from({length:44},(_,n)=>'export function extra'+n+'() { return 0 }')
  ].join('\n'));
  const i=indexProject(dir);
  const names=i.methods.map(m=>m.name);
  for(const name of ['Store.constructor','Store.value','Store.open','Store.submit','Store.prototype.extra','extra43'])assert(names.includes(name),name);
  assert.equal(names.filter(n=>n==='Store.value').length,2);
  const result=callContext(i.methods,i.edges,'', ['render','Store.value'],[],[{file:'store.js',line:3},{file:'outside.js',line:10}]);
  assert(result.chains.some(p=>p.length===2&&p[0].from.name==='render'&&p[0].to.name==='Store.open'&&p[1].to.ref==='store.js#L3'));
  assert.equal(result.reportedStack[0].method.ref,'store.js#L3');
  assert.equal(result.reportedStack[1].method,null);
  assert(!result.chains.flat().some(edge=>edge.to.ref==='store.js#L4'));
});

test('public spellings can locate plugin assignments and retain unresolved boundaries',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'intlas-calls-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'plugin.js'),'export default (proto) => {\n proto.rotate = function (x) { return x.adjust() }\n}');
  fs.writeFileSync(path.join(dir,'other.js'),'export class Other { rotate() {} }');
  const i=indexProject(dir);
  const graph=callContext(i.methods,i.edges,'unexpected adjustment',['app().rotate'],['plugin.js'],[],i.unresolvedCalls);
  assert.deepEqual(graph.methods.map(m=>m.name),['proto.rotate']);
  assert.deepEqual(graph.chains,[]);
  assert.equal(graph.unresolvedSites[0].expression,'adjust');
});
