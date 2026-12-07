import type {Entry} from './model.js';

type Boundary = NonNullable<Entry['boundaryCases']>[number];

export function evidenceRefs(entry:Pick<Entry,'refs'|'boundaryCases'|'expectationSource'>) {
  const tests=(entry.boundaryCases??[]).flatMap(c=>[c.test?.ref,c.expectationSource?.ref].filter((r):r is string=>!!r));
  if(entry.expectationSource)tests.push(entry.expectationSource.ref);
  return tests.length?[...new Set([...entry.refs,...tests])]:entry.refs;
}

// Pin each citation to the actual assertion in a bounded source range.
// A file name or a passing suite alone cannot establish case coverage.
function hasQuote(test:NonNullable<Boundary['test']>, contents:Map<string,string>,kind:'documentation'|'test') {
  const match=/^([^#]+)#L([1-9]\d*)(?:-L?([1-9]\d*))?$/.exec(test.ref);
  if(!match)return false;
  const start=Number(match[2]),end=Number(match[3]??match[2]);
  const lines=contents.get(match[1])?.split(/\r?\n/);
  if(!lines||end<start||end-start>=40||end>lines.length)return false;
  const testPath=/(?:^|\/)(?:__tests__|tests?|specs?|testing)(?:[./_-]|$)|(?:[._-])(?:test|spec)(?:[._-]|$)/i.test(match[1]);
  const nearby=lines.slice(Math.max(0,start-61),end).join('\n');
  const inlineTest=/(?:\b(?:it|test|describe)\s*\(|#\[test\]|@Test\b|\b(?:def test_|func Test))/.test(nearby);
  if(kind==='test'&&!testPath&&!inlineTest)return false;
  if(kind==='documentation'&&!/\.(?:mdx?|rst|txt|adoc)$/i.test(match[1]))return false;
  const normalize=(text:string)=>text.trim().replace(/\s+/gu,' ');
  return normalize(lines.slice(start-1,end).join('\n')).includes(normalize(test.assertion));
}

type Source=NonNullable<Entry['expectationSource']>;
function supported(source:Source,contents:Map<string,string>) {
  return hasQuote({ref:source.ref,assertion:source.quote},contents,source.kind);
}

export function validateBoundaryCases(entry:Entry,contents:Map<string,string>) {
  if(entry.expectationSource&&!supported(entry.expectationSource,contents))throw new Error('Expectation citation unavailable: '+entry.expectationSource.ref);
  if(!entry.boundaryCases?.length)return;
  if(entry.layer!=='rules'&&entry.layer!=='architecture')throw new Error('Boundary cases belong to a rule or architecture constraint.');
  for(const item of entry.boundaryCases){
    if(item.test&&!hasQuote(item.test,contents,'test'))throw new Error('Assertion not found at its cited lines: '+item.test.ref);
    if(item.expectationSource&&!supported(item.expectationSource,contents))throw new Error('Expectation citation unavailable: '+item.expectationSource.ref);
  }
}

export function ruleSource(e:Entry,contents:Map<string,string>,freshness:string) {
  if(freshness!=='current')return null;
  if(e.expectationSource&&supported(e.expectationSource,contents))return e.expectationSource;
  if(e.review==='confirmed'&&e.author==='human')return {kind:'human_confirmation',entry:e.id,version:e.version};
  return null;
}

export function boundaryCoverage(entry:Entry,contents:Map<string,string>,freshness:string) {
  const cases=(entry.boundaryCases??[]).map(({scenario,expected,test,expectationSource})=>{
    const current=freshness==='current';
    const verified=current&&test&&hasQuote(test,contents,'test');
    const source=current&&expectationSource&&supported(expectationSource,contents)?expectationSource:
      verified&&test?{kind:'test',ref:test.ref,quote:test.assertion}:null;
    return {scenario,expected:source?expected??null:null,expectationSource:source,
      status:verified?'assertion_found':'to_check',
      ...(verified&&test?{test:test.ref,assertion:test.assertion}:{}),
      ...(!source?{reason:'Expected behavior needs independent evidence.'}:{})};
  });
  return {status:cases.length?'mapped':'not_assessed',cases};
}
