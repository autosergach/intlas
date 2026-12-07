import test from 'node:test';
import assert from 'node:assert/strict';
import {workingFiles} from '../dist/working-files.js';

test('a pipeline failure points to the workflow before corroborating manifests',()=>{
 const contents=new Map([['package.json','package manager build workspace core'],
  ['.github/workflows/ci.yml','steps: install build typecheck'],
  ['src/build.ts','export function build() {}']]);
 const refs=[...contents.keys()];
 const entries=[{layer:'code',refs:['src/build.ts','package.json']},{layer:'checks',refs:refs.slice().reverse()}];
 assert.equal(workingFiles('CI build fails on a fresh runner',refs,entries,contents)[0],'.github/workflows/ci.yml');
 assert.equal(workingFiles('CI build fails in src/build.ts',refs,entries,contents)[0],'src/build.ts');
});

test('implementation, tests and documentation are distinct task targets',()=>{
 const refs=['test/cache.js','src/cache.js','readme.md'];
 const contents=new Map(refs.map(file=>[file,'cache stale response']));
 const entries=[{layer:'code',refs:[refs[1]]},{layer:'checks',refs:[refs[0]]}];
 assert.equal(workingFiles('fix stale cache response',refs,entries,contents)[0],refs[1]);
 assert.equal(workingFiles('update readme.md',refs,entries,contents)[0],refs[2]);
 assert.deepEqual(workingFiles('repair',[],[],contents),[]);
});
