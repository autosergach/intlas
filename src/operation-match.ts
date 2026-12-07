import type {Entry} from './model.js';
import {terms} from './task-selection.js';

type Case = NonNullable<Entry['boundaryCases']>[number];
type Hit = {entry:Entry, item:Case, score:number, conditions:number};
const boundaryTerms=new Set("zero null undefined empty nonempty missing infinite infinity nan overflow underflow negative positive invalid".split(" "));
const conflicts=[['positive','negative'],['empty','nonempty'],['valid','invalid'],['enabled','disabled']];
const noise=new Set('fix bug task issue wrong behavior expected result properly returns return input operation method case value other incorrect report support'.split(' '));

function tokens(text:string) {
  const values=terms(text.replace(/_/g,' '));
  for(const word of [...values]){
    if(/^[a-z]{3,}ing$/.test(word)){
      const stem=word.slice(0,-3).replace(/([b-df-hj-np-tv-z])\1$/,'$1');
      values.delete(word);values.add(stem);
    }
  }
  for(const n of text.match(/\b\d+\b/g)??[])values.add(n==='0'?'zero':n);
  for(const word of values)if(noise.has(word))values.delete(word);
  return values;
}

function nameKey(name:string) {
  return name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ')??'';
}

function namedOperations(names:string[],description:string,hints:string[]) {
  const namesByKey=new Map<string,string[]>();
  for(const name of names){
    const key=nameKey(name);
    namesByKey.set(key,[...(namesByKey.get(key)??[]),name]);
  }
  const exact=new Set<string>();
  const shortNames=new Map<string,string[]>();
  for(const name of names){
    const suffix=name.split(/[.#:]+/).pop()!;
    const key=nameKey(suffix);
    shortNames.set(key,[...(shortNames.get(key)??[]),name]);
  }
  for(const hint of hints){
    if(names.includes(hint))exact.add(hint);
    else {
      const key=nameKey(hint);
      const group=namesByKey.get(key)??shortNames.get(key);
      if(group?.length===1)exact.add(group[0]);
    }
  }
  // Respect punctuation for class and instance methods. Consume a full
  // qualified identifier so Store.read does not select Store.read.all.
  const identifiers=description.match(/[\p{L}\p{N}_$]+(?:[.#:]+[\p{L}\p{N}_$]+)*/gu)??[];
  const remaining=identifiers.filter(id=>{
    if(!names.includes(id))return true;
    exact.add(id);return false;
  });
  const query=' '+nameKey(remaining.join(' '))+' ';
  for(const [key,group] of namesByKey)if(key&&group.length===1&&query.includes(' '+key+' '))exact.add(group[0]);
  return exact;
}

// Compare each scenario against the symptom itself. Rule prose and expected
// results may describe several cases or repeat the buggy implementation.
export function matchCases(entries:Entry[],description:string,hints:string[]=[]) {
  const names=[...new Set(entries.flatMap(e=>e.operation?[e.operation]:[]))];
  const named=namedOperations(names,description,hints);
  const query=tokens(description);
  const documents=entries.flatMap(entry=>(entry.boundaryCases??[]).map(item=>({
    entry,item,words:tokens(item.scenario)
  }))).filter(doc=>doc.entry.operation);
  const frequency=new Map<string,number>();
  for(const doc of documents)for(const word of doc.words)frequency.set(word,(frequency.get(word)??0)+1);
  const hits=new Map<string,Hit[]>();
  for(const {entry,item,words} of documents){
    const name=entry.operation!;
    if(hints.length&&!named.has(name))continue;
    const apiWords=tokens(name);
    const matches=[...words].filter(w=>query.has(w)&&!apiWords.has(w));
    if(!matches.length)continue;
    const literal=tokens(item.scenario.replace(/\b\w*[a-z][A-Z]\w*\b/g,''));
    if(conflicts.some(pair=>pair.some((w,i)=>query.has(w)&&!query.has(pair[1-i])&&literal.has(pair[1-i])&&!literal.has(w))))continue;
    const apiOverlap=[...apiWords].some(w=>query.has(w));
    if(!named.has(name)&&(named.size&&!apiOverlap||matches.length<(apiOverlap?2:3)))continue;
    // Favor the concrete condition over option names repeated in many scenarios.
    const condition=matches.filter(w=>literal.has(w));
    const score=matches.reduce((n,w)=>n+(literal.has(w)?1:0.25)*Math.log1p(documents.length/(frequency.get(w)??1)),0)
      *Math.sqrt(condition.length||0.25);
    const list=hits.get(name)??[];
    const conditions=condition.filter(w=>boundaryTerms.has(w)||/^\d+$/.test(w)).length;
    list.push({entry,item,score,conditions});
    hits.set(name,list);
  }
  const operations=new Set(named);
  const selected=new Map<Entry,Case[]>();
  let best=0;
  for(const list of hits.values())for(const hit of list)best=Math.max(best,hit.score);
  for(const [name,list] of hits){
    list.sort((a,b)=>b.conditions-a.conditions||b.score-a.score);
    if(!named.has(name)&&list[0].score<0.7*best)continue;
    operations.add(name);
    const scenarios=new Set<string>();
    for(const hit of list){
      if(scenarios.size===3||hit.conditions<list[0].conditions||hit.score<0.65*list[0].score)break;
      const key=hit.item.scenario.trim().toLowerCase();
      if(scenarios.has(key))continue;
      scenarios.add(key);
      selected.set(hit.entry,[...(selected.get(hit.entry)??[]),hit.item]);
    }
  }
  return {operations:[...operations],selected};
}
