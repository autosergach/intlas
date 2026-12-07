import ts from 'typescript';
import type {Edge} from './model.js';
import {terms} from './task-selection.js';

type Callable = ts.FunctionLikeDeclaration & {body:ts.ConciseBody};
export type Method = {id:string;name:string;file:string;line:number;endLine:number;kind:string};
function implementation(n:ts.Node):n is Callable {
  return ts.isFunctionLike(n)&&'body' in n&&!!n.body;
}
function memberName(node:ts.Node & {name?:ts.PropertyName}):string|undefined {
  const name=node.name;
  if(!name)return;
  if(ts.isComputedPropertyName(name))return ts.isStringLiteralLike(name.expression)?name.expression.text:name.getText();
  return ts.isStringLiteralLike(name)?name.text:name.getText();
}
function binding(n:ts.Node):string|undefined {
  const p=n.parent;
  if(ts.isVariableDeclaration(p)||ts.isPropertyDeclaration(p)||ts.isPropertyAssignment(p))return p.name.getText();
  if(ts.isBinaryExpression(p)&&p.operatorToken.kind===ts.SyntaxKind.EqualsToken&&p.right===n)return p.left.getText();
}
function label(n:Callable) {
  const name=ts.isConstructorDeclaration(n)?'constructor':binding(n)??memberName(n);
  if(!name)return;
  let p=n.parent;
  if(ts.isPropertyDeclaration(p)||ts.isPropertyAssignment(p))p=p.parent;
  if(ts.isClassLike(p)||ts.isObjectLiteralExpression(p)){
    const owner=ts.isClassLike(p)?p.name?.text??binding(p):binding(p);
    if(owner)return owner+'.'+name;
  }
  return name;
}

export function codeGraph(sources:ts.SourceFile[],checker:ts.TypeChecker,relative:(path:string)=>string) {
  const methods:Method[]=[];
  const declaration=new Map<ts.Node,Method>();
  for(const sf of sources){
    const file=relative(sf.fileName);
    function collect(n:ts.Node){
      if(implementation(n)){
        const name=label(n);
        if(name){
          const pos=sf.getLineAndCharacterOfPosition(n.getStart(sf));
          const m={id:file+'@'+(pos.line+1)+':'+(pos.character+1),name,file,line:pos.line+1,
            endLine:sf.getLineAndCharacterOfPosition(n.end).line+1,kind:ts.SyntaxKind[n.kind]};
          methods.push(m);declaration.set(n,m);
          if(ts.isVariableDeclaration(n.parent)||ts.isPropertyAssignment(n.parent)||ts.isPropertyDeclaration(n.parent))declaration.set(n.parent,m);
        }
      }
      ts.forEachChild(n,collect);
    }
    collect(sf);
  }
  const calls:Edge[]=[];
  const unresolvedCalls:{caller:string;expression:string;file:string;line:number}[]=[];
  for(const sf of sources){
    function visit(n:ts.Node,caller?:Method){
      // A call inside an anonymous callback belongs to that callback.
      if(implementation(n))caller=declaration.get(n);
      let target:ts.Node|undefined;
      if(caller&&(ts.isCallExpression(n)||ts.isNewExpression(n))){
        target=checker.getResolvedSignature(n)?.declaration;
      }else if(caller&&ts.isPropertyAccessExpression(n)){
        const write=ts.isBinaryExpression(n.parent)&&n.parent.left===n&&n.parent.operatorToken.kind===ts.SyntaxKind.EqualsToken;
        target=checker.getSymbolAtLocation(n.name)?.declarations?.find(write?ts.isSetAccessorDeclaration:ts.isGetAccessorDeclaration);
      }
      const callee=target&&declaration.get(target);
      if(caller&&callee)calls.push({from:caller.id,to:callee.id,relation:'calls',evidence:{file:caller.file,line:sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1}});
      if(caller&&!callee&&(ts.isCallExpression(n)||ts.isNewExpression(n))){
        const expression=n.expression;
        const name=ts.isPropertyAccessExpression(expression)?expression.name.text:
          ts.isIdentifier(expression)?expression.text:undefined;
        if(name)unresolvedCalls.push({caller:caller.id,expression:name,file:caller.file,line:sf.getLineAndCharacterOfPosition(expression.getStart(sf)).line+1});
      }
      ts.forEachChild(n,child=>visit(child,caller));
    }
    visit(sf);
  }
  return {methods,calls,unresolvedCalls};
}

type Frame={file:string;line:number};
const ref=(m:Method)=>({name:m.name,ref:m.file+'#L'+m.line});
const normal=(s:string)=>s.replace(/(?:\.prototype\.|[#:]+)/g,'.').toLowerCase();
export function callContext(methods:Method[],edges:Edge[],description:string,names:string[],files:string[],stack:Frame[]=[],unresolved:ReturnType<typeof codeGraph>['unresolvedCalls']=[]) {
  const ids=new Map(methods.map(m=>[m.id,m]));
  const preferred=new Set(files.map(s=>s.split('#')[0]));
  const hints=new Set(names.map(normal));
  const identifiers=description.match(/[\w$]+(?:[.#:]+[\w$]+)*/g)??[];
  const identifiersLower=new Set(identifiers.map(normal));
  const query=terms(description);
  const known=new Set(methods.map(m=>normal(m.name)));
  const aliases=new Set([...hints].filter(h=>!known.has(h)).map(h=>h.split('.').pop()!));
  const score=(m:Method)=>{
    const full=normal(m.name),short=full.split('.').pop()!;
    const named=hints.has(full)?20:hints.has(short)?12:identifiersLower.has(full)&&(!hints.size||full.includes('.'))?15:
      aliases.has(short)&&preferred.has(m.file)?10:!hints.size&&identifiersLower.has(short)?6:0;
    const words=[...terms(m.name)].filter(w=>query.has(w));
    return named?named+(preferred.has(m.file)?3:0):!hints.size&&preferred.has(m.file)&&words.length>=2?words.length:0;
  };
  const ranked=methods.map(m=>({m,s:score(m)})).filter(v=>v.s>0).sort((a,b)=>b.s-a.s);
  const selected=ranked.slice(0,12);
  const weights=new Map(selected.map(v=>[v.m.id,v.s]));
  const outgoing=new Map<string,Edge[]>();
  for(const e of edges)if(e.relation==='calls'){
    const list=outgoing.get(e.from)??[];list.push(e);outgoing.set(e.from,list);
  }
  const paths:{edges:Edge[];score:number}[]=[];
  for(const {m,s} of selected){
    const queue:{id:string;path:Edge[]}[]=[{id:m.id,path:[]}];
    const seen=new Set([m.id]);
    for(let i=0;i<queue.length&&i<400;i++){
      const {id,path}=queue[i];
      if(path.length>=5)continue;
      for(const edge of outgoing.get(id)??[]){
        if(seen.has(edge.to))continue;
        seen.add(edge.to);
        const next=[...path,edge],end=weights.get(edge.to);
        if(end||(!path.length&&outgoing.get(id)?.length===1))paths.push({edges:next,score:end?s+end+30-next.length:s});
        queue.push({id:edge.to,path:next});
      }
    }
  }
  paths.sort((a,b)=>b.score-a.score);
  const chains=paths.slice(0,3).map(p=>p.edges.map(e=>({from:ref(ids.get(e.from)!),to:ref(ids.get(e.to)!),at:e.evidence.file+'#L'+e.evidence.line})));
  // A supplied stack records actual frames in innermost-first order. Keep
  // gaps visible; two frames on opposite sides of a gap need not be adjacent.
  const frames=stack.map(f=>{
    const candidates=methods.filter(m=>m.file===f.file&&m.line<=f.line&&f.line<=m.endLine)
      .sort((a,b)=>(a.endLine-a.line)-(b.endLine-b.line));
    const first=candidates[0],second=candidates[1];
    const unique=first&&(!second||first.endLine-first.line!==second.endLine-second.line);
    return {at:f.file+'#L'+f.line,method:unique?ref(first):null};
  });
  // Keep the unresolved boundary distinct from a resolved edge. These are
  // source expressions, not claims about which runtime function was called.
  const unresolvedSites=unresolved.filter(c=>weights.has(c.caller)).map(c=>{
    const overlap=[...terms(c.expression)].filter(w=>query.has(w)).length;
    return {c,score:weights.get(c.caller)!+overlap*8};
  }).sort((a,b)=>b.score-a.score).slice(0,6).map(({c})=>({
    from:ref(ids.get(c.caller)!),expression:c.expression,at:c.file+'#L'+c.line
  }));
  return {methods:selected.map(v=>ref(v.m)),methodMatches:ranked.length,chains,unresolvedSites,basis:'static call sites',...(frames.length?{reportedStack:frames}: {})};
}
