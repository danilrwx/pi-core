import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

export type CoordinatorMode = 'agent' | 'orchestrator' | 'planner';
type Restricted = Exclude<CoordinatorMode, 'agent'>;
type Session = { original: string[]; allowed: Set<string>; mode: CoordinatorMode };
const reads = new Set(['read', 'grep', 'find', 'ls', 'index']);
const delegation = new Set(['task', 'delegate', 'orchestrate']);
const coordination = new Set([...delegation, 'memory']);
const guidance = {
  agent: 'Do the work yourself with the available tools. Never delegate, launch subagents or run managed plans.',
  planner: 'Plan only. Inspect with available read tools, track todos, ask questions and propose a plan. Never execute commands, edit files, delegate, run checks or change memory. Do not use tools outside the current grants.',
  orchestrator: 'Coordinate the work. Answer simple questions locally using available read tools. Delegate edits and checks via delegate with access:{} for local work. Workers and testers can run shell and background jobs. For cluster access or publication, request only the specific user-authorized scope via access. Resolve child requests within existing authority; ask the user before expanding it. Continue independent work. Token budgets are per delegation, not per session. A new delegate call gets a fresh budget. Never suggest a new chat or agent mode for a budget stop. Inspect saved evidence and split unfinished work instead. If the necessary tools are unavailable, explain the limit and offer /agents mode agent in this same chat. A mode change is not consent to an external action. Never run shell commands or edit files yourself. Do not use tools outside the current grants.',
};

// Only the interactive parent has a default policy. Worker SDK sessions keep their own grants.
export function installCoordinator(pi: ExtensionAPI): (ctx: ExtensionContext, mode?: CoordinatorMode) => CoordinatorMode {
  const sessions = new Map<string, Session>();
  const lookup = (ctx: ExtensionContext) => sessions.size ? sessions.get(ctx.sessionManager.getSessionId()) : undefined;

  function permitted(mode: Restricted) {
    return pi.getAllTools().filter(tool => tool.exposure !== 'hidden' && !tool.namespace && !tool.reachesTools &&
      (reads.has(tool.name) || tool.name === 'question' || tool.name === 'todo_write' ||
       (mode === 'orchestrator' && coordination.has(tool.name))));
  }

  function restrict(state: Session, mode: Restricted) {
    if (state.mode === 'agent') {
      // Preserve delegation grants hidden by agent mode, not late additions.
      const active = new Set(pi.getActiveTools().filter(name => !delegation.has(name)));
      state.original = [...new Set([...state.original.filter(name => delegation.has(name) || active.has(name)), ...active])];
    }
    const tools = permitted(mode);
    // In codemode "only", direct tools are still active: removing codemode unhides them.
    // Only promote script-only readers already callable via that active wrapper. An
    // inactive direct reader may have been explicitly disabled by the user.
    const allowed = new Set(tools.map(t => t.name));
    const next = state.original.filter(name => allowed.has(name));
    if (state.original.includes('codemode')) {
      for (const {name, exposure} of tools) {
        if (exposure === 'codemode' && reads.has(name) && !next.includes(name)) next.push(name);
      }
    }
    state.allowed = new Set(next);
    state.mode = mode;
    pi.setActiveTools(next);
  }

  function enterAgent(state: Session) {
    // Never rebuild from getAllTools: that would activate ungranted tools.
    pi.setActiveTools(state.original.filter(name => !delegation.has(name)));
    state.mode = 'agent';
  }

  pi.on?.('session_start', (_event, ctx) => {
    if (ctx.mode !== 'tui') return;
    const id = ctx.sessionManager.getSessionId();
    if (sessions.has(id)) return;
    const state: Session = { original: [...pi.getActiveTools()], allowed: new Set(), mode: 'orchestrator' };
    sessions.set(id, state);
    restrict(state, 'orchestrator');
  });
  pi.on?.('session_shutdown', (_event, ctx) => {
    const state = lookup(ctx);
    if (!state) return;
    pi.setActiveTools(state.original);
    sessions.delete(ctx.sessionManager.getSessionId());
  });
  pi.on?.('before_agent_start', (event, ctx) => {
    const state = lookup(ctx);
    if (!state) return;
    if (state.mode === 'agent') {
      const options = event.systemPromptOptions;
      options.selectedTools = options.selectedTools.filter(name => !delegation.has(name));
      options.sections.coordinator = guidance.agent;
      return;
    }
    // Late extensions can add tools after startup. Pi reapplies the turn's own
    // selectedTools after this event, independently of setActiveTools().
    const names = new Set(permitted(state.mode).map(t => t.name));
    const options = event.systemPromptOptions;
    options.selectedTools = options.selectedTools.filter(name => state.allowed.has(name) && names.has(name));
    delete options.sections.codemode;
    options.sections.coordinator = guidance[state.mode];
  });
  pi.on?.('tool_call', (event, ctx) => {
    const state = lookup(ctx);
    if (!state) return;
    if (state.mode === 'agent') {
      if (delegation.has(event.toolName)) return {block:true, reason:'Delegation requires orchestrator mode.'};
      return;
    }
    // setActiveTools controls declarations, not nested calls to deferred tools.
    if (event.parentToolCallId !== undefined || !state.allowed.has(event.toolName) ||
        !pi.getActiveTools().includes(event.toolName) || !permitted(state.mode).some(t => t.name === event.toolName)) {
      return { block: true, reason: `Tool not permitted in ${state.mode} mode. Stay within the current grants.` };
    }
  });

  return (ctx, mode) => {
    const state = lookup(ctx);
    if (!state) return 'agent';
    if (mode && mode !== state.mode) {
      if (mode === 'agent') enterAgent(state);
      else restrict(state, mode);
    }
    return state.mode;
  };
}
