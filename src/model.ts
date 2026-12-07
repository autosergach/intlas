import { z } from 'zod';

const Ref = z.string().min(1).max(500);
export const RuleSchema = z.object({
  id: z.string().regex(/^[\w.-]+$/), title: z.string().min(1).max(200),
  statement: z.string().min(1).max(4000), rationale: z.string().max(2000).default(''),
  owner: z.string().max(200).default('Unassigned'), featureIds: z.array(z.string()).default([]),
  sources: z.array(Ref).min(1).max(30), code: z.array(Ref).default([]), checkIds: z.array(z.string()).default([])
});
export const FeatureSchema = z.object({
  id: z.string().regex(/^[\w.-]+$/), title: z.string().min(1).max(200),
  description: z.string().default(''), goals: z.array(z.string()).default([]),
  behavior: z.array(z.string()).default([]), architecture: z.array(z.string()).default([]),
  code: z.array(Ref).default([]),
  patterns: z.array(z.object({title:z.string(), description:z.string(), refs:z.array(Ref).default([])})).default([]),
  style: z.array(z.object({title:z.string(), description:z.string(), refs:z.array(Ref).default([])})).default([]),
  unknowns: z.array(z.string()).default([])
});
export const CheckSchema = z.object({
  id: z.string().regex(/^[\w.-]+$/), title: z.string().max(200),
  command: z.array(z.string().min(1)).min(1).max(50),
  timeoutMs: z.number().int().min(100).max(120000).default(30000),
  refs: z.array(Ref).default([])
});
export const Layers = ['goals','behavior','rules','architecture','patterns','style','code','checks'] as const;
const ExpectationSourceSchema=z.object({
 kind:z.enum(['documentation','test']),
 ref:Ref.regex(/#L[1-9]\d*(?:-L?[1-9]\d*)?$/),
 quote:z.string().trim().min(1).max(600)
});
const BoundaryCaseSchema = z.object({
 scenario:z.string().trim().min(1).max(240),
 expected:z.string().trim().min(1).max(400).optional(),
 expectationSource:ExpectationSourceSchema.optional(),
 test:z.object({
  ref:Ref.regex(/#L[1-9]\d*(?:-L?[1-9]\d*)?$/),
  assertion:z.string().trim().min(1).max(600)
 }).optional()
});
export const EntrySchema = z.object({
 id:z.string().regex(/^[\w.:-]+$/), layer:z.enum(Layers), title:z.string().min(1).max(200), text:z.string().max(12000),
 featureIds:z.array(z.string()).default([]), refs:z.array(Ref).max(100).default([]), links:z.array(z.string()).default([]),
 basis:z.enum(['fact','inference','decision']).default('inference'), review:z.enum(['draft','confirmed','rejected']).default('draft'),
 author:z.string().default('agent'), updatedAt:z.string().default(''), version:z.number().int().positive().default(1),
 operation:z.string().trim().min(1).max(120).optional(),
 expectationSource:ExpectationSourceSchema.optional(),
 boundaryCases:z.array(BoundaryCaseSchema).max(16).optional(),
 evidenceHash:z.string().default(''), unknowns:z.array(z.string()).default([])
});
export type Entry=z.infer<typeof EntrySchema>;
export const IssueSchema=z.object({id:z.string().regex(/^[\w.:-]+$/),kind:z.enum(['unknown','conflict']),title:z.string().min(1).max(200),text:z.string().max(12000),refs:z.array(Ref).default([]),entryIds:z.array(z.string()).default([]),status:z.enum(['open','resolved']).default('open'),author:z.string().default('agent'),updatedAt:z.string().default('')});
export const ManifestSchema = z.object({
  schemaVersion:z.union([z.literal(1),z.literal(2)]), name:z.string().min(1).max(200), description:z.string().default(''),
  features:z.array(FeatureSchema).max(300).default([]), rules:z.array(RuleSchema).max(1000).default([]),
  checks:z.array(CheckSchema).max(100).default([]), entries:z.array(EntrySchema).max(10000).default([]), issues:z.array(IssueSchema).max(10000).default([])
}).superRefine((m,ctx)=>{
  const ids=new Set<string>();
  for(const list of [m.features,m.rules,m.checks,m.entries,m.issues]) {
    for(const x of list){if(ids.has(x.id))ctx.addIssue({code:'custom',message:`Duplicate id: ${x.id}`});ids.add(x.id);}
  }
  for(const issue of m.issues)for(const id of issue.entryIds)if(!m.entries.some(e=>e.id===id))ctx.addIssue({code:'custom',message:`Unknown issue entry: ${id}`});
  for(const e of m.entries){
    for(const id of e.featureIds)if(!m.features.some(f=>f.id===id))ctx.addIssue({code:"custom",message:`Unknown feature: ${id}`});
    for(const id of e.links)if(!ids.has(id))ctx.addIssue({code:"custom",message:`Unknown link: ${id}`});
  }
  for(const r of m.rules){
    for(const id of r.featureIds)if(!m.features.some(f=>f.id===id))ctx.addIssue({code:'custom',message:`Unknown feature: ${id}`});
    for(const id of r.checkIds)if(!m.checks.some(c=>c.id===id))ctx.addIssue({code:'custom',message:`Unknown check: ${id}`});
  }
});
export function normalizeLegacy(raw:any){
 if(raw?.schemaVersion!==1)return raw;
 const groups=['features','rules','checks'] as const;
 if(groups.some(k=>raw[k]!==undefined&&!Array.isArray(raw[k])))return raw;
 if(groups.some(k=>new Set((raw[k]??[]).map((x:any)=>x.id)).size!==(raw[k]??[]).length))return raw;
 const copy=structuredClone(raw);const used=new Set<string>();const reserved=new Set<string>(groups.flatMap(k=>(copy[k]??[]).map((x:any)=>x.id)));
 const checkMap=new Map<string,string>();
 for(const k of groups)for(const x of copy[k]??[]){const old=x.id;if(used.has(old)){let next=k+'-'+old;while(reserved.has(next))next='legacy-'+next;x.id=next;reserved.add(next);if(k==='checks')checkMap.set(old,next);}used.add(x.id);}
 for(const r of copy.rules??[])r.checkIds=(r.checkIds??[]).map((cid:string)=>checkMap.get(cid)??cid);
 return copy;
}
export type Manifest=z.infer<typeof ManifestSchema>;
export type Rule=z.infer<typeof RuleSchema>;
export type Feature=z.infer<typeof FeatureSchema>;
export type Check=z.infer<typeof CheckSchema>;
export type FileRecord={path:string;hash:string;bytes:number;kind:'code'|'document'|'config'};
export type SymbolRecord={id:string;name:string;file:string;kind:string;line:number;endLine:number;signature:string};
export type Edge={from:string;to:string;relation:'imports'|'references'|'calls';evidence:{file:string;line:number}};
export type Confirmation={ruleId:string;fingerprint:string;by:string;at:string};
export type CheckResult={id:string;status:'pass'|'fail'|'timeout'|'error'|'disabled'|'not_run'|'stale';snapshotId:string;at:string;durationMs:number;output:string;exitCode:number|null;note?:string};
export class IntlasError extends Error {
  constructor(public code:string,message:string){super(message);this.name='IntlasError';}
}
