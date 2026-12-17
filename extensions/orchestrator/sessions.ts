import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import type { AgentSession, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { nativeJobs } from './jobs.ts';
import type { repetition } from './repetition.ts';

// A child owns its Pi history. Each assignment owns its signal, jobs, budget and listeners.
export type Child = {
  session:AgentSession; tools:string[]; jobs?:ReturnType<typeof nativeJobs>;
};
type Binding = {role:string; root:string; route:string; scope?:{publish?:string;infrastructure?:string}};
export type Agent = {
  id:string; parent:string; call:string; key:string; role:string; model?:string; difficulty?:number;
  state:'running'|'waiting'|'idle'|'closed'; count:number; child?:Child; timer?:NodeJS.Timeout;
  context?:number|null; activity?:ReturnType<ReturnType<typeof repetition>['report']>;
};

function binding({role,root,route,scope}:Binding) {
  const {dev,ino}=statSync(root);
  return JSON.stringify([role,root,dev,ino,route,scope?.publish,scope?.infrastructure]);
}

export function agentSessions() {
  const entries = new Map<string,Agent>();
  function dispose(agent:Agent) {
    clearTimeout(agent.timer);
    entries.delete(agent.id);
    agent.state='closed';
    agent.child?.jobs?.close();
    agent.child?.session.dispose();
    agent.child=undefined;
  }
  function visible(ctx:ExtensionContext, agent:Agent) {
    return agent.parent===ctx.sessionManager.getSessionId() && (agent.state==='running' ||
      ctx.sessionManager.getBranch().some(e=>e.type==='message' && e.message.role==='toolResult' &&
        e.message.toolName==='delegate' && !e.message.isError && e.message.toolCallId===agent.call));
  }
  function lookup(ctx:ExtensionContext,id:string) {
    const agent=entries.get(id);
    if (!agent || agent.state==='running' || !visible(ctx,agent)) throw new Error('Agent unavailable on this branch. Inspect existing work before assigning a fresh agent.');
    return agent;
  }
  function check(ctx:ExtensionContext,id:string,b:Binding) {
    const agent=lookup(ctx,id);
    if (agent.key!==binding(b)) throw new Error('Agent role, worktree, preset or scope changed. Use a fresh agent.');
    return agent;
  }
  function begin(ctx:ExtensionContext, call:string, b:Binding, id?:string):Agent {
    const parent=ctx.sessionManager.getSessionId();
    const agent:Agent=id ? check(ctx,id,b) : {parent,call,key:binding(b),role:b.role,id:b.role+'-'+randomUUID().slice(0,12),count:0,state:'idle'};
    clearTimeout(agent.timer);
    agent.state='running';
    agent.call=call;
    agent.count++;
    entries.set(agent.id,agent);
    return agent;
  }
  function finish(agent:Agent, state:'waiting'|'idle'|'closed') {
    if (state==='closed' || !agent.child || agent.state==='closed') return dispose(agent);
    agent.state=state;
    agent.context=agent.child.session.getContextUsage()?.percent ?? null;
    entries.delete(agent.id);
    entries.set(agent.id,agent);
    agent.timer=setTimeout(()=>dispose(agent),60*60*1000).unref();
    const idle=[...entries.values()].filter(a=>a.parent===agent.parent && a.state!=='running');
    for (const old of idle.slice(0,-16)) dispose(old);
  }
  function close(ctx:ExtensionContext,ids:string[]) {
    const selected=ids.map(id=>lookup(ctx,id));
    for (const agent of selected) dispose(agent);
  }
  function clear(parent:string) {
    for (const agent of entries.values()) if (agent.parent===parent) dispose(agent);
  }
  const list=(ctx:ExtensionContext)=>[...entries.values()].filter(a=>visible(ctx,a));
  return {begin,check,finish,close,clear,list};
}
