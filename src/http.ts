import http from 'node:http';
import type {Workflow} from './workflow.js';
import {dispatch} from './operations.js';

// Private transport between the stdio client and the shared project process.
export function createHttp(workflow:Workflow, token:string, stop:()=>void) {
  return http.createServer(async (req,res) => {
    const send=(status:number,body:unknown)=>{
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(body));
    };
    try {
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host??'') || req.headers.origin) {
        return send(403,{error:'Local clients only.'});
      }
      if (req.headers['x-intlas-token']!==token) return send(403,{error:'Invalid token.'});
      if (req.method==='GET' && req.url==='/health') {
        return send(200,{root:workflow.intlas.root,allowChecks:workflow.intlas.allowChecks});
      }
      if (req.method==='POST' && req.url==='/stop') {
        res.once('finish',stop);
        return send(200,{stopping:true});
      }
      if (req.method!=='POST' || req.url!=='/rpc') return send(404,{error:'Unknown operation.'});
      const chunks:Buffer[]=[];
      let bytes=0;
      for await (const chunk of req) {
        bytes+=chunk.length;
        if (bytes>1024*1024) return send(413,{error:'Request is too large.'});
        chunks.push(chunk);
      }
      const {name,args}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return send(200,await dispatch(workflow,name,args??{}));
    } catch (error) {
      const message=error instanceof Error?error.message:String(error);
      send(/CONFLICT|CHANGED/.test(message)?409:400,{error:message});
    }
  });
}
