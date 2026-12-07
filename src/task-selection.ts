import type {Entry, Feature} from './model.js';

const stopWords = new Set(
  ('the this that with from into should please add update change make for and how are any its when using or at every some by while as an in to of on after before then via run regression coverage focused preserve keep include ' +
  'для как при это нужно сделать добавить изменить').split(' ')
);
// Normalize identifiers and common inflections without a project-specific vocabulary.
export function terms(text: string): Set<string> {
  const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const result = new Set<string>();
  for (let word of words) {
    if (word.length < 2 || stopWords.has(word)) continue;
    if (/^[a-z]{3,}ies$/.test(word)) word = word.slice(0, -3) + 'y';
    else if (/^[a-z]{3,}s$/.test(word) && !word.endsWith('ss')) word = word.slice(0, -1);
    result.add(word);
  }
  return result;
}

export function rankEntries<T extends Entry>(description: string, explicit: string[], features: Feature[], entries: T[]): T[] {
  const query = terms(description);
  const documents = entries.map(entry => ({
    entry,
    title: terms(entry.title),
    text: terms([entry.text,entry.operation??'',...(entry.boundaryCases??[]).map(c=>c.scenario+' '+(c.expected??''))].join(' ')),
    paths: terms(entry.refs.map(ref => ref.split('#')[0]).join(' ')),
  }));
  const counts = new Map<string, number>();
  for (const doc of documents) {
    for (const word of new Set([...doc.title, ...doc.text, ...doc.paths])) {
      if (query.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  function score(words: Set<string>) {
    let total = 0;
    for (const word of query) {
      if (words.has(word)) total += Math.log(1 + (entries.length + 1) / (1 + (counts.get(word) ?? 0)));
    }
    return total;
  }
  const scores = new Map(documents.map(doc => [doc.entry.id,
    3 * score(doc.title) + score(doc.text) + score(doc.paths),
  ]));
  const featureScores = new Map(features.map(f => [f.id,
    4 * score(terms(f.id + ' ' + f.title)) + 2 * score(terms(f.description)),
  ]));
  // A specific entry is stronger evidence of feature ownership than a project-wide overview.
  const evidence = new Map<string, number[]>();
  for (const entry of entries) {
    if (entry.featureIds.length !== 1) continue;
    const id = entry.featureIds[0];
    const values = evidence.get(id) ?? [];
    values.push(scores.get(entry.id)!);
    evidence.set(id, values);
  }
  for (const [id, values] of evidence) {
    const strongest = values.sort((a,b) => b-a).slice(0,3);
    featureScores.set(id, (featureScores.get(id) ?? 0) + strongest.reduce((a,b) => a+b, 0) / strongest.length);
  }
  const bestFeature = Math.max(0, ...featureScores.values());
  const scope = new Set(explicit.length ? explicit : [...featureScores]
    .filter(([, value]) => value > 0 && value >= 0.9 * bestFeature)
    .map(([id]) => id));
  const inScope = (e: T) => e.featureIds.length > 0 && e.featureIds.every(id => scope.has(id));
  const best = entries.reduce((max, e) => Math.max(max,
    (!scope.size || inScope(e) || !e.featureIds.length) ? scores.get(e.id)! : 0), 0);
  const selected = new Set<T>();
  const supportingLayers = new Set(['rules', 'code', 'checks']);
  const ranked = [...entries].sort((a,b) => scores.get(b.id)! - scores.get(a.id)! || a.id.localeCompare(b.id));
  const covered = new Set<string>();
  for (const e of ranked) {
    const direct = scores.get(e.id)!;
    const scoped = inScope(e);
    const matchesText = direct > 0 && direct >= best * 0.55;
    // Keep an implementation, constraint and check for each matched capability, even
    // when the task and its test use different words. Do not copy every sibling.
    const supports = scoped && supportingLayers.has(e.layer)
      && e.featureIds.some(id => !covered.has(id + ':' + e.layer));
    if ((scoped || (!explicit.length && !e.featureIds.length)) && matchesText || supports
      || (scoped && explicit.length > 0 && best === 0 && selected.size === 0)) {
      selected.add(e);
      for (const id of e.featureIds) covered.add(id + ':' + e.layer);
    }
  }
  // Recover a directly linked rule, implementation or check without expanding through shared files or hubs.
  const seeds = new Set([...selected].filter(e => scores.get(e.id)! > 0 && scores.get(e.id)! >= best * 0.55).map(e => e.id));
  const outgoing = new Set(entries.filter(e => seeds.has(e.id)).flatMap(e => e.links));
  for (const e of entries) {
    if (e.featureIds.length || !['rules','checks','code'].includes(e.layer)) continue;
    if (outgoing.has(e.id) || e.links.some(id => seeds.has(id))) selected.add(e);
  }
  return ranked.filter(entry => selected.has(entry));
}
