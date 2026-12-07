import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';import {gitContext} from '../dist/git.js';
test('Git base, rename and branch metadata are optional and read only',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'intlas-git-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe',encoding:'utf8'});
 assert.equal(gitContext(root).available,false);git('init');git('config','user.email','intlas-test@example.invalid');git('config','user.name','Intlas Test');
 fs.writeFileSync(path.join(root,'old.ts'),'export const value=1;\n');git('add','old.ts');git('commit','-m','fixture');const first=gitContext(root).head;
 git('mv','old.ts','new.ts');assert.equal(gitContext(root).changes[0].from,'old.ts');git('commit','-m','rename');
 const previous=gitContext(root,'HEAD~1');assert.equal(previous.baseCommit,first);assert(previous.changes.some(c=>c.status.startsWith('R')));
 git('checkout','-b','validation');assert.equal(gitContext(root).branch,'validation');assert.equal(gitContext(root,'--help').available,false);
});
