import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const cli=path.resolve('dist/cli.js');
test('CLI lists and forgets a project without deleting its map',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'intlas-cli-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const project=path.join(temp,'example');const home=path.join(temp,'catalog');fs.mkdirSync(path.join(project,'.intlas'),{recursive:true});fs.mkdirSync(path.join(home,'projects'),{recursive:true});
 const file=path.join(project,'.intlas/project.json');fs.writeFileSync(file,'{"name":"example"}');
 const id=createHash('sha256').update(fs.realpathSync(project)).digest('hex');fs.writeFileSync(path.join(home,'projects',id+'.json'),JSON.stringify({id,root:fs.realpathSync(project),name:'example'}));
 const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env:{...process.env,INTLAS_HOME:home}});
 assert.match(run('--help').stdout,/intlas projects/);assert.match(run('doctor').stdout,/Node.js/);assert.match(run('projects').stdout,/example/);
 assert.notEqual(run('forget','--project',project).status,0);assert.equal(run('forget','--project',project,'--yes').status,0);
 assert.match(run('projects').stdout,/No registered projects/);assert.equal(fs.readFileSync(file,'utf8'),'{"name":"example"}');
});
