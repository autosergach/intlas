import ts from 'typescript';
import {codeGraph} from './call-graph.js';
import path from 'node:path';
import { hash, scan } from './files.js';
import type { Edge, SymbolRecord } from './model.js';
const programCache=new Map<string,ts.Program>();
const sourceCache=new Map<string,{text:string;source:ts.SourceFile;options:string}>();
export function indexProject(root:string){
 const scanned=scan(root);const code=scanned.files.filter(f=>f.kind==='code');
 let options:ts.CompilerOptions={target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext,noEmit:true,skipLibCheck:true};
 const raw=scanned.contents.get('tsconfig.json');
 if(raw){const cfg=ts.parseConfigFileTextToJson('tsconfig.json',raw);if(!cfg.error){const converted=ts.convertCompilerOptionsFromJson(cfg.config.compilerOptions??{},root);options={...options,...converted.options};}}
 options.allowJs=true;
 // Use only scanned source files: never resolve libraries, dependencies or code outside the selected root.
 const host=ts.createCompilerHost(options);const files=new Map([...scanned.contents].map(([f,c])=>[path.resolve(root,f),c]));
 host.fileExists=f=>files.has(path.resolve(f));host.readFile=f=>files.get(path.resolve(f));
 const optionsKey=JSON.stringify(options);
 host.getSourceFile=(f,languageVersion)=>{const text=files.get(path.resolve(f));if(text===undefined)return undefined;const cached=sourceCache.get(f);if(cached?.text===text&&cached.options===optionsKey)return cached.source;const source=ts.createSourceFile(f,text,languageVersion,true);sourceCache.set(f,{text,source,options:optionsKey});return source;};
 for(const f of sourceCache.keys())if(f.startsWith(root+path.sep)&&!files.has(path.resolve(f)))sourceCache.delete(f);
 const directories=new Set<string>();for(const file of files.keys()){let dir=path.dirname(file);while(dir!==path.dirname(dir)){directories.add(dir);dir=path.dirname(dir);}}
 host.directoryExists=dir=>directories.has(path.resolve(dir));
 const resolutionCache=ts.createModuleResolutionCache(root,f=>f,options);
 const program=ts.createProgram(code.map(f=>path.join(root,f.path)),options,host,programCache.get(root));programCache.set(root,program);const checker=program.getTypeChecker();
 const symbols:SymbolRecord[]=[];const edges:Edge[]=[];const unresolved:{file:string;line:number;specifier:string}[]=[];
 const byDeclaration=new Map<ts.Node,string>();
 const relative=(f:string)=>path.relative(root,f).split(path.sep).join('/');
 const sourceFiles=program.getSourceFiles().filter(s=>files.has(path.resolve(s.fileName)));
 function declarationName(n:ts.Node):string|undefined {
   if(ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n)||ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n)||ts.isEnumDeclaration(n))return n.name?.getText();
   if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name))return n.name.text;
   if(ts.isMethodDeclaration(n))return n.name.getText();return undefined;
 }
 for(const sf of sourceFiles){
  function visit(n:ts.Node,parents:string[]){
   const name=declarationName(n);let scope=parents;
   if(name){const qualified=[...parents,name].join('.');const id=`symbol:${relative(sf.fileName)}#${qualified}`;
    const line=sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1;
    symbols.push({id,name:qualified,file:relative(sf.fileName),kind:ts.SyntaxKind[n.kind],line,endLine:sf.getLineAndCharacterOfPosition(n.end).line+1,signature:n.getText(sf).split('\n')[0].slice(0,220)});
    byDeclaration.set(n,id);scope=[...parents,name];
   }
   ts.forEachChild(n,c=>visit(c,scope));
  }visit(sf,[]);
 }
 for(const sf of sourceFiles){
  function visit(n:ts.Node){
   if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&n.moduleSpecifier&&ts.isStringLiteral(n.moduleSpecifier)){
    const spec=n.moduleSpecifier.text;const resolved=ts.resolveModuleName(spec,sf.fileName,options,host,resolutionCache).resolvedModule;
    const line=sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1;
    if(resolved&&files.has(path.resolve(resolved.resolvedFileName)))edges.push({from:`file:${relative(sf.fileName)}`,to:`file:${relative(resolved.resolvedFileName)}`,relation:'imports',evidence:{file:relative(sf.fileName),line}});
    else unresolved.push({file:relative(sf.fileName),line,specifier:spec});
   }
   if(ts.isIdentifier(n)){
    let sym=checker.getSymbolAtLocation(n);if(sym&&(sym.flags&ts.SymbolFlags.Alias)){try{sym=checker.getAliasedSymbol(sym);}catch{}}
    const decl=sym?.declarations?.find(d=>byDeclaration.has(d));
    if(decl){let parent:ts.Node|undefined=n.parent;while(parent&&!byDeclaration.has(parent))parent=parent.parent;
     const from=parent?byDeclaration.get(parent):undefined;const to=byDeclaration.get(decl)!;
     if(from&&from!==to)edges.push({from,to,relation:'references',evidence:{file:relative(sf.fileName),line:sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1}});
    }
   }ts.forEachChild(n,visit);
  }visit(sf);
 }
 const dedup=[...new Map(edges.map(e=>[`${e.from}|${e.to}|${e.relation}`,e])).values()];
 const graph=codeGraph(sourceFiles,checker,relative);
 return {...scanned,symbols,methods:graph.methods,unresolvedCalls:graph.unresolvedCalls,edges:[...dedup,...graph.calls],unresolved,sourceHash:hash(JSON.stringify(scanned.files.map(f=>[f.path,f.hash]))),indexedAt:new Date().toISOString()};
}
export type Index=ReturnType<typeof indexProject>;
