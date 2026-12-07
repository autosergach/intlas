import type {Entry} from './model.js';

const common = new Set('a an the to of in at for it is as by or on be and with should when from project fix issue bug update please file this that using src js ts npm'.split(' '));
function terms(text:string) {
  return new Set((text.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word=>word.length>1 && !common.has(word)));
}

// Rank owners separately from corroborating docs and tests. The index already
// holds source text; this query does not load files or invoke a model.
export function workingFiles(description:string, candidates:string[], ranked:Entry[], contents:Map<string,string>) {
  const query=terms(description);
  const wantsTests=/\b(add|write|update|fix)\s+(?:a |the )?(?:regression |unit )?tests?\b/i.test(description);
  const wantsDocs=/\b(documentation|readme|document the)\b/i.test(description);
  const literals=[...description.matchAll(/[`"“]([^`"”\n]{3,100})[`"”]/g)].map(m=>m[1].toLowerCase());
  // CI failures belong to the executable pipeline. Package manifests and
  // lockfiles often repeat its vocabulary but do not schedule its steps.
  const pipelineTask=/\b(ci|continuous integration|workflow|pipeline|runner[s]?|build job|deploy job)\b/i.test(description);
  const setupTask=/\b(package.manager setup|fresh.runner|runner setup)\b/i.test(description);
  const paths=new Set(candidates.map(ref=>ref.split('#')[0]));
  const explicit=new Set(description.split(/[\s`"'(),:;]+/).map(s=>s.replace(/^\.\//,'').replace(/[.!?]$/,'')));
  for(const file of contents.keys())if(explicit.has(file))paths.add(file);
  const docs=[...paths].filter(file=>contents.has(file) && (explicit.has(file)||wantsDocs||!/\.(?:mdx?|txt)$/i.test(file))).map(file=>{
    const body=contents.get(file)!.toLowerCase();
    const names=terms(file);
    const words=terms(body);
    return {file,body,names,words};
  });
  const weights=new Map([...query].map(q=>{
    const count=docs.filter(d=>d.names.has(q)||d.words.has(q)).length;
    return [q,1+Math.log((1+docs.length)/(1+count))];
  }));
  function score(d:typeof docs[number]) {
    const test=/(?:^|\/)(?:__tests__|tests?|specs?)(?:[./]|$)|\.(?:test|spec)\./i.test(d.file);
    const doc=/\.(?:mdx?|txt)$/i.test(d.file);
    let value=0;
    for(const [q,weight] of weights) {
      if(d.names.has(q))value+=3*weight;
      if(d.words.has(q))value+=weight;
    }
    for(const literal of literals)if(d.body.includes(literal))value+=5;
    let ownership=0;
    for(const [i,e] of ranked.slice(0,8).entries()) {
      const first=e.refs.findIndex(ref=>ref.split('#')[0]===d.file);
      if(first<0)continue;
      const role=e.layer==='code'?10:e.layer==='checks'?3:4;
      ownership=Math.max(ownership,role/Math.sqrt(i+1)+(first===0?2:0));
    }
    value+=ownership;
    const pipeline=/^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|azure-pipelines\.ya?ml|Jenkinsfile|\.circleci\/config\.yml)$/i.test(d.file);
    if(pipeline && (pipelineTask || setupTask))value+=30;

    if(test&&!wantsTests)value*=0.45;
    if(doc&&!wantsDocs)value*=0.35;
    return value;
  }
  return docs.map(d=>({file:d.file,score:score(d),exact:explicit.has(d.file)}))
    .sort((a,b)=>Number(b.exact)-Number(a.exact)||b.score-a.score||a.file.localeCompare(b.file))
    .slice(0,6).map(x=>x.file);
}
