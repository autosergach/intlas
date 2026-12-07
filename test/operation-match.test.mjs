import test from 'node:test';
import assert from 'node:assert/strict';
import {matchCases} from '../dist/operation-match.js';

const rule=(operation,...scenarios)=>({operation,boundaryCases:scenarios.map(scenario=>({scenario}))});
const read=rule('Store.read','expired session cookie','new session cookie');
const instance=rule('Store#read','UTC clock crosses midnight');
const write=rule('Store.write','expired session cookie','database disconnected');
const entries=[read,instance,write];

test('multiple public operations share a symptom without leaking sibling cases',()=>{
  const result=matchCases(entries,'Store.read and Store.write fail on an expired session cookie');
  assert.deepEqual(result.operations,['Store.read','Store.write']);
  assert.deepEqual([...result.selected.values()].map(items=>items.map(i=>i.scenario)),[['expired session cookie'],['expired session cookie']]);
  assert.deepEqual(matchCases(entries,'Store#read only').operations,['Store#read']);
  assert.equal(matchCases(entries,'Store#read only').selected.size,0);
});
test('distinctive symptoms find multiple unnamed operations; explicit scopes restrict retrieval',()=>{
  const symptom='expired session cookie';
  assert.deepEqual(matchCases(entries,symptom).operations,['Store.read','Store.write']);
  assert.deepEqual(matchCases(entries,symptom,['Store#read']).operations,['Store#read']);
  assert.equal(matchCases(entries,symptom,['Store#read']).selected.size,0);
  assert.deepEqual(matchCases(entries,'session issue').operations,[]);
  assert.deepEqual(matchCases(entries,symptom,['unknown']).operations,[]);
});

test('a concrete boundary outranks other scenarios sharing the same API and option',()=>{
  const move=rule('Ledger.move','negative balance reaches zero during transfer',
    'negative balance during transfer with multiple accounts',
    'positive balance reaches zero during transfer');
  const result=matchCases([move],'Ledger.move fails on a transfer when a negative balance reaches zero');
  assert.deepEqual(result.selected.get(move).map(c=>c.scenario),['negative balance reaches zero during transfer']);
});

test('one known name does not hide a second exact name in the symptom',()=>{
  const r=matchCases(entries,'Store.write fails on an expired session cookie',['Store.read']);
  assert.deepEqual(r.operations,['Store.read','Store.write']);
  assert.deepEqual([...r.selected.keys()],[read,write]);
});

test('short hints resolve only when a single public qualifier owns the method',()=>{
  const send=rule('Mailbox.send','expired session cookie');
  const flush=rule('Queue#flush','expired session cookie');
  assert.deepEqual(matchCases([send,flush],'expired session cookie',['send','flush']).operations,['Mailbox.send','Queue#flush']);
  assert.deepEqual(matchCases([send,rule('Queue.send','expired session cookie')],'expired session cookie',['send']).operations,[]);
});
