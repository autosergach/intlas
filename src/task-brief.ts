import {matchCases} from './operation-match.js';
import {boundaryCoverage,ruleSource} from './boundary-cases.js';
import {workingFiles} from './working-files.js';
import type {Entry, Manifest} from './model.js';

type Evidence = Entry & {freshness: string};
const constraint = (e: Entry) => e.layer === 'rules' || e.layer === 'architecture';
const related = (a: Entry, b: Entry) => a.links.includes(b.id) || b.links.includes(a.id);
const isDocument = (ref: string) => /\.(md|mdx|txt)(#|$)/i.test(ref);

// Resolve the evidence while building the response. A link ID on its own is
// insufficient: a client would have to ask for the linked entry again.
export function taskBrief(description: string, ranked: Entry[], map: Manifest, current: (e: Entry) => Evidence,
                          exists: (ref: string) => boolean, contents: Map<string,string>, operationHints:string[]=[]) {
  const available = map.entries.filter(e => e.review !== 'rejected');
  const anchors = ranked.slice(0, 3);
  const linked = available.filter(e => anchors.some(a => related(a, e)));
  const {operations,selected}=matchCases(available.filter(constraint),description,operationHints);
  const operation=operations.length===1?operations[0]:null;
  const scoped=available.filter(e=>constraint(e)&&e.operation&&operations.includes(e.operation));
  const general=[...new Set([...ranked,...linked])].filter(e=>constraint(e)&&!e.operation&&!e.boundaryCases?.length);
  const constraints=[...selected.keys(),...scoped.filter(e=>!e.boundaryCases?.length),...general.slice(0,4)];
  const used = new Set<Entry>(available.filter(constraint));
  const unconfirmedCases=[];
  const rules=[];
  for(const e of constraints){
    const {freshness}=current(e);
    const source=ruleSource(e,contents,freshness);
    const coverage=boundaryCoverage({...e,boundaryCases:selected.get(e)},contents,freshness);
    if(!source){
      if(coverage.cases.length)unconfirmedCases.push({entry:e.id,operation:e.operation,cases:coverage.cases});
      continue;
    }
    const legacy=map.rules.find(r=>e.links.includes(r.id));
    rules.push({id:e.id,operation:e.operation,statement:e.text||e.title,sources:legacy?.sources??e.refs,
      expectationSource:source,basis:e.basis,review:e.review,freshness,boundaryCoverage:coverage});
  }
  const evidence = [...new Set([...anchors, ...constraints, ...ranked, ...linked])];
  const files: string[] = constraints.flatMap(e =>
    map.rules.find(r => e.links.includes(r.id))?.code.filter(exists) ?? []);
  // A directly matched check may point to a test as the working file.
  const primary = ranked[0];
  if (primary?.layer === 'checks') files.push(...primary.refs.filter(exists));
  const fileEvidence = [...new Set([...anchors, ...evidence.filter(e => e.layer === 'code'), ...evidence])];
  for (const e of fileEvidence) {
    if (!['code','rules','architecture','behavior','patterns'].includes(e.layer)) continue;
    const refs = e.refs.filter(ref => (e.layer === 'code' || !isDocument(ref)) && exists(ref));
    if (refs.length) files.push(...refs);
  }
  const checks = evidence.filter(e => e.layer === 'checks').slice(0, 3).map(e => {
    used.add(e);
    return {id:e.id, method:e.text || e.title, sources:e.refs,
      command:map.checks.find(c => e.links.includes(c.id))?.command, freshness:current(e).freshness};
  });
  for (const e of constraints) {
    const rule = map.rules.find(r => e.links.includes(r.id));
    if (!rule) continue;
    for (const c of map.checks.filter(c => rule.checkIds.includes(c.id))) {
      if (!checks.some(k => k.id === c.id || evidence.find(x => x.id === k.id)?.links.includes(c.id))) {
        checks.push({id:c.id, method:c.title, sources:c.refs, command:c.command,
          freshness:c.refs.length && c.refs.every(exists) ? 'source_available' : 'unknown'});
      }
    }
  }
  for (const e of evidence) files.push(...e.refs.filter(exists));
  const orderedFiles = workingFiles(description,files,ranked,contents);
  const missing = [!rules.length && 'rule', !rules.some(r => r.sources.length) && 'source',
    !orderedFiles.length && 'file', !checks.length && 'verification'].filter(Boolean);
  const context = anchors.filter(e => !used.has(e)).map(e => ({
    id:e.id, summary:e.text || e.title, sources:e.refs, freshness:current(e).freshness}));
  return {operation,operations,unconfirmedCases,startHere:orderedFiles[0] ?? null, rules, files:orderedFiles, verification:checks, missing, ...(context.length ? {context} : {})};
}
