import {z} from 'zod';
import {EntrySchema,IssueSchema,FeatureSchema,Layers} from './model.js';
import type {Workflow} from './workflow.js';
export const toolSchemas={
 intlas_methods:z.object({file:z.string().optional(),query:z.string().optional(),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(30)}),
 intlas_status:z.object({}), intlas_overview:z.object({offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(30)}),intlas_inspect:z.object({id:z.string()}),
 intlas_search:z.object({query:z.string().max(500)}),intlas_source:z.object({ref:z.string(),startLine:z.number().int().positive().optional(),limit:z.number().int().min(1).max(500).optional()}),
 intlas_impact:z.object({files:z.array(z.string()).max(200).optional()}),intlas_verify:z.object({id:z.string()}),
 intlas_scan:z.object({action:z.enum(['start','resume','pause','cancel','decline','reset']),scanId:z.string().optional(),consent:z.boolean().default(false),scope:z.array(z.string()).max(100).default([]),depth:z.enum(['auto','compact','detailed']).default('auto')}),
 intlas_scan_next:z.object({scanId:z.string()}),intlas_scan_submit:z.object({scanId:z.string(),jobId:z.string(),assignmentId:z.string(),requestId:z.string(),entries:z.array(EntrySchema).max(100).default([]),issues:z.array(IssueSchema).max(100).default([]),features:z.array(FeatureSchema).max(100).default([]),layerGaps:z.array(z.object({layer:z.enum(Layers),reason:z.string().trim().min(10).max(1000)})).max(8).default([]),fileReviews:z.array(z.object({path:z.string(),summary:z.string().min(10).max(2000)})).max(100).default([]),notes:z.string().max(12000).default('')}),
 intlas_model_propose:z.object({requestId:z.string(),revision:z.string(),entries:z.array(EntrySchema).max(100),issues:z.array(IssueSchema).max(100).default([]),features:z.array(FeatureSchema).max(100).default([]),reason:z.string().max(12000)}),
 intlas_review_proposal:z.object({proposalId:z.string(),action:z.enum(['accept','reject']),revision:z.string(),userApproved:z.literal(true)}),
 intlas_user_edit_entry:z.object({action:z.enum(['save','confirm']),revision:z.string(),entry:EntrySchema,userApproved:z.literal(true).describe('True only after the user explicitly requested this exact change or confirmation.')}),
 intlas_task_context:z.object({stack:z.array(z.object({file:z.string().min(1).max(500),line:z.number().int().positive()})).max(32).optional(),description:z.string().min(1).max(12000),operation:z.string().trim().min(1).max(120).optional().describe("Exact API or operation name if known."),operations:z.array(z.string().trim().min(1).max(120)).max(32).optional().describe("All known affected API operations. Describe the concrete symptom separately."),featureIds:z.array(z.string()).default([])}),
 intlas_task_review:z.object({taskId:z.string(),layers:z.array(z.object({layer:z.enum(Layers),applicability:z.enum(['applicable','not_applicable','unknown']),reason:z.string().min(1),entryIds:z.array(z.string()).default([])})).max(8).default([])})
};
export type ToolName=keyof typeof toolSchemas;
export const descriptions:Record<ToolName,string>={
 intlas_methods:'Page through indexed JS/TS implementations, including constructors and accessors. Filter by exact file or method name fragment.',
 intlas_status:'Read onboarding offer, scan progress, changed files. Ask user before starting a scan.',
 intlas_overview:'Page through features, map entries, open issues and pending proposals.',intlas_inspect:'Inspect feature, layer entry, proposal, rule, check or symbol, including sources.',
 intlas_search:'Search project features, layer entries, rules and symbols.',intlas_source:'Read indexed source by line range; use nextLine to continue.',
 intlas_impact:'Find impacted layers and dependencies using current and previous graphs. Not complete runtime analysis.',
 intlas_verify:'Run a preconfigured trusted check only when enabled at server startup.',intlas_scan:'Record consent or decline; start, pause, resume or cancel agent-led scanning. Intlas does not call an LLM.',
 intlas_scan_next:'Get the next file batch (all relevant layers together), then final synthesis. Continue until completed; never silently narrow a full scan.',intlas_scan_submit:'Submit grounded findings for an assignment. Results become proposals for human review. Use an idempotency requestId.',
 intlas_model_propose:'Propose model changes with sources and expected revision. Never confirms as a human.',intlas_review_proposal:'Accept or reject one inspected proposal only on explicit user instruction.',intlas_user_edit_entry:'Save or confirm one entry only on explicit user instruction. This is a workflow convention, not identity authentication.',intlas_task_context:'Call first for coding tasks. Open startHere and consult the supplied rules, sources and checks. The full map is unnecessary.',intlas_task_review:'Optional: compare files before and after a task. Layer notes are optional.'
};
export async function dispatch(w:Workflow,name:string,raw:unknown){
 if(!Object.hasOwn(toolSchemas,name))throw new Error('Unknown tool');
 const x:any=toolSchemas[name as ToolName].parse(raw);
 await w.intlas.refreshAsync(true);
 switch(name){
 case 'intlas_methods':{const rows=w.intlas.index.methods.filter(m=>(!x.file||m.file===x.file)&&(!x.query||m.name.toLowerCase().includes(x.query.toLowerCase())));return {total:rows.length,methods:rows.slice(x.offset,x.offset+x.limit),nextOffset:x.offset+x.limit<rows.length?x.offset+x.limit:null};}
 case 'intlas_status':return w.status();case 'intlas_overview':return w.overview(x.offset,x.limit);
 case 'intlas_inspect':return w.inspect(x.id);case 'intlas_search':return w.search(x.query);case 'intlas_source':return w.source(x.ref,x.startLine,x.limit);
 case 'intlas_impact':return w.impact(x.files??w.intlas.changedFiles());case 'intlas_verify':return w.intlas.verify(x.id);
 case 'intlas_scan':return w.scan(x.action,x.scanId,x.consent,x.scope,x.depth);case 'intlas_scan_next':return w.next(x.scanId);case 'intlas_scan_submit':return w.submit(x);
 case 'intlas_model_propose':{const p=w.propose(x);return {id:p.id,state:p.state,revision:w.revision(),duplicateCandidates:p.duplicateCandidates};}
 case 'intlas_review_proposal':{w.reviewProposal(x.proposalId,x.action,x.revision);return {id:x.proposalId,action:x.action,revision:w.revision()};}case 'intlas_user_edit_entry':{w.edit({kind:'entry',action:x.action,revision:x.revision,value:x.entry});return w.inspect(x.entry.id);}case 'intlas_task_context':return w.taskContext(x.description,x.featureIds,x.operation,x.operations,x.stack);case 'intlas_task_review':return w.taskReview(x);
 }
}
