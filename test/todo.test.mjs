import assert from "node:assert/strict";
import test from "node:test";
import { jiti } from "./host.mjs";
const { normalizeTodos, counts, summary, readProgress } = await jiti.import("../extensions/todo/state.ts");
const { trackFlow, FLOW_PROGRESS, FLOW_CANCEL } = await jiti.import('../extensions/lib/flow-progress.ts');
const { todoLines, flowLines } = await jiti.import("../extensions/todo/view.ts");
const plugin = await jiti.import("../extensions/todo/index.ts");

const theme = { fg: (_token, text) => text, bold: (text) => text };
const tui = { requestRender() {} };

function harness(branch = [], sessionId = "s1") {
  const tools = new Map(), commands = new Map(), shortcuts = new Map(), handlers = new Map();
  const entries = [], widgets = new Map(), notices = [];
  const pi = {
    events: {on(name,fn) { handlers.set(name,fn); }, emit(name,data) { handlers.get(name)?.(data); }},
    registerTool(tool) { tools.set(tool.name, tool); },
    registerCommand(name, command) { commands.set(name, command); },
    registerShortcut(key, shortcut) { shortcuts.set(key, shortcut); },
    on(name, handler) { handlers.set(name, handler); },
    appendEntry(customType, data) { entries.push({ type: "custom", customType, data }); },
  };
  plugin.default(pi);
  const context = {
    mode: "tui", sessionManager: { getSessionId: () => sessionId, getBranch: () => branch },
    ui: {
      setWidget(key, value) { value === undefined ? widgets.delete(key) : widgets.set(key, value); },
      notify(message, type) { notices.push({ message, type }); },
    },
  };
  return {
    pi, tools, commands, shortcuts, handlers, entries, widgets, notices, context,
    async emit(name, event = {}, ctx = context) { await handlers.get(name)?.(event, ctx); },
    render() {
      const factory = widgets.get("todo");
      return typeof factory === "function" ? factory(tui, theme).render(80) : [];
    },
    call: (args, ctx = context) => tools.get("todo_write").execute("call", args, undefined, undefined, ctx),
    command: (args, ctx = context) => commands.get("todos").handler(args, ctx),
  };
}

test("todo normalization trims, defaults and rejects invalid input", () => {
  assert.deepEqual(normalizeTodos([{ content: "  Write\x1b[31m parser ", status: "in_progress", activeForm: " writing " }]),
    [{ content: "Write parser", status: "in_progress", activeForm: "writing" }]);
  assert.deepEqual(normalizeTodos([{ content: "A" }]), [{ content: "A", status: "pending" }]);
  assert.throws(() => normalizeTodos({}), /must be an array/);
  assert.throws(() => normalizeTodos([{ content: " " }]), /must not be empty/);
  assert.throws(() => normalizeTodos([{ content: "A", status: "done" }]), /invalid status/);
  assert.throws(() => normalizeTodos(Array.from({ length: 51 }, (_, i) => ({ content: `t${i}` }))), /At most 50/);
});

test("counts and summary describe progress and the active item", () => {
  const todos = normalizeTodos([
    { content: "A", status: "completed" }, { content: "B", status: "in_progress", activeForm: "doing B" }, { content: "C" },
  ]);
  assert.deepEqual(counts(todos), { total: 3, completed: 1, inProgress: 1, cancelled: 0 });
  assert.equal(summary(todos), "Todos updated: 1/3 completed · in progress: doing B");
  assert.equal(summary([]), "Todos cleared");
});

test("panel shows glyphs, active label, overflow and collapsed state", () => {
  const todos = normalizeTodos([
    { content: "Write parser", status: "completed" },
    { content: "Wire CLI", status: "in_progress", activeForm: "wiring CLI" },
    { content: "Add tests", status: "pending" },
  ]);
  const lines = todoLines(todos, { theme, width: 80, maxRows: 10 });
  assert.match(lines[0], /Todos \(1\/3\)/);
  assert.match(lines.join("\n"), /\[✓\] Write parser/);
  assert.match(lines.join("\n"), /\[•\] Wire CLI — wiring CLI/);
  const capped = todoLines(todos, { theme, width: 80, maxRows: 3 });
  assert.equal(capped.length, 3);
  assert.match(capped.at(-1), /\+2 more \(1 completed, 1 other\)/);
  const collapsed = todoLines(todos, { theme, width: 80, collapsed: true });
  assert.equal(collapsed.length, 1);
  assert.match(collapsed[0], /alt\+t expand/);
  assert.deepEqual(todoLines([], { theme }), []);
});

test("todo_write persists snapshots, skips no-ops and renders the panel", async () => {
  const h = harness();
  await h.emit("session_start");
  await h.emit("agent_start");
  const first = await h.call({ todos: [{ content: "Plan", status: "completed" }, { content: "Build", status: "in_progress" }] });
  assert.equal(first.content[0].text, "Todos updated: 1/2 completed · in progress: Build");
  assert.equal(h.entries.length, 1);
  assert.equal(h.entries[0].customType, "pi-core:todo");
  assert.equal(h.entries[0].data.todos.length, 2);
  assert.deepEqual(first.details.counts, { total: 2, completed: 1, inProgress: 1, cancelled: 0 });
  assert.match(h.render().join("\n"), /\[•\] Build/);
  const again = await h.call({ todos: [{ content: "Plan", status: "completed" }, { content: "Build", status: "in_progress" }] });
  assert.match(again.content[0].text, /No change/);
  assert.equal(h.entries.length, 1);
  await h.call({ todos: [] });
  assert.deepEqual(h.render(), []);
  assert.equal(h.entries.length, 2);
});

test("state restores from custom entries, falls back to tool details and stays per session", async () => {
  const branch = [
    { type: "custom", customType: "pi-core:todo", data: { todos: [{ content: "Old", status: "pending" }] } },
    { type: "custom", customType: "pi-core:todo", data: { todos: [{ content: "Latest", status: "completed" }, { content: "Next" }] } },
  ];
  const h = harness(branch);
  await h.emit("session_start");
  assert.match(h.render().join("\n"), /Latest/);
  await h.command("");
  assert.match(h.notices.at(-1).message, /Todos \(1\/2\)/);

  const fallback = harness([{ type: "message", message: { role: "toolResult", toolName: "todo_write", details: { todos: [{ content: "From details", status: "pending" }] } } }]);
  await fallback.emit("session_start");
  assert.match(fallback.render().join("\n"), /From details/);

  const other = harness([], "s2");
  await other.emit("session_start");
  await h.call({ todos: [{ content: "Only s1", status: "pending" }] });
  assert.doesNotMatch(other.render().join("\n"), /Only s1/);
});

test("/tasks opens the same saved list as /todos without changing it", async () => {
  const h = harness();
  await h.emit("session_start");
  await h.call({ todos: [{ content: "Check logs", status: "pending" }] });
  await h.commands.get("tasks").handler("", h.context);
  await h.command("");
  assert.match(h.notices[0].message, /Check logs/);
  assert.deepEqual(h.notices[0], h.notices[1]);
  assert.equal(h.entries.length, 1);
});

test("/todos clear, collapse shortcut and argument completions work", async () => {
  const h = harness();
  await h.emit("session_start");
  await h.call({ todos: [{ content: "A", status: "pending" }] });
  await h.command("collapse");
  assert.equal(h.render().length, 1);
  h.shortcuts.get("alt+t").handler();
  assert.ok(h.render().length > 1);
  await h.command("clear");
  assert.equal(h.entries.at(-1).data.todos.length, 0);
  const completions = h.commands.get("todos").getArgumentCompletions("");
  assert.deepEqual(completions.map((item) => item.value), ["clear", "collapse", "expand"]);
});

test("invalid tool input is reported as a tool error without changing state", async () => {
  const h = harness();
  await h.emit("session_start");
  const result = await h.call({ todos: [{ content: "" }] });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /must not be empty/);
  assert.equal(h.entries.length, 0);
});

test("completed todos clear on the next user message, not on custom runs", async () => {
  const h = harness();
  await h.emit("session_start");
  await h.call({ todos: [{ content: "Build", status: "completed" }, { content: "Ship", status: "cancelled" }] });
  await h.emit("agent_end");
  assert.match(h.render().join("\n"), /Build/);
  await h.emit("before_agent_start", { messageType: "custom" });
  assert.match(h.render().join("\n"), /Build/);
  assert.equal(h.entries.length, 1);
  await h.emit("before_agent_start", { messageType: "user" });
  assert.deepEqual(h.render(), []);
  assert.equal(h.entries.length, 2);
  assert.deepEqual(h.entries[1].data.todos, []);
});

test("incomplete todos survive agent_end and the next user message", async () => {
  const h = harness();
  await h.emit("session_start");
  await h.call({ todos: [{ content: "Build", status: "completed" }, { content: "Test", status: "pending" }] });
  await h.emit("agent_end");
  await h.emit("before_agent_start", { messageType: "user" });
  assert.match(h.render().join("\n"), /Test/);
  assert.equal(h.entries.length, 1);
});

test("a restored all-completed list clears on the next user message", async () => {
  const branch = [
    { type: "custom", customType: "pi-core:todo", data: { todos: [{ content: "Done", status: "completed" }] } },
  ];
  const h = harness(branch);
  await h.emit("session_start");
  assert.match(h.render().join("\n"), /Done/);
  await h.emit("before_agent_start", { messageType: "user" });
  assert.deepEqual(h.render(), []);
  assert.equal(h.entries.length, 1);
});

test('orchestrator updates the existing panel, preserves manual tasks and restores only the final snapshot',async t=>{
  const h=harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  await h.call({todos:[{content:'Manual',status:'in_progress'}]});
  const bus = data => h.handlers.get(FLOW_PROGRESS)(data);
  trackFlow('other','hidden',bus).task('x','worker','running');
  assert.doesNotMatch(h.render().join('\n'),/hidden/);
  const flow=trackFlow('s1','demo',bus);
  flow.stage('research');
  for(const id of ['A','B','C']) flow.task(id,'explorer','running',{goal:'Read '+id,dependsOn:[]});
  flow.task('D','reviewer','pending',{goal:'Review\x1b[31m report',dependsOn:['A','B']});
  const panel=h.widgets.get('todo')(tui,theme);
  const text=()=>panel.render(80).join('\n');
  assert.match(text(),/3 active/);
  assert.match(text(),/waiting A,B/);
  assert.doesNotMatch(text(),/\x1b/);
  flow.task('B','explorer','completed');
  assert.match(text(),/2 active/);
  assert.match(text(),/waiting A$/m);
  assert.equal(h.entries.length,1);
  flow.spending('est. $0.24 · $0.96 cheaper (80%) vs parent rates');
  assert.match(text(),/cheaper/);
  await h.command('collapse');
  assert.equal(panel.render(80).length,1);
  assert.match(text(),/est. /);
  await h.command('expand');
  flow.task('A','explorer','blocked');
  flow.finish('needs_decision');
  assert.match(text(),/needs_decision/);
  assert.match(text(),/cancelled/);
  assert.equal(h.entries.length,2);
  const restored=harness(h.entries);
  await restored.emit('session_start');
  assert.match(restored.render().join('\n'),/needs_decision/);
  await restored.command('');
  assert.match(restored.notices.at(-1).message,/Review report/);
  assert.match(restored.notices.at(-1).message,/Manual/);
  await restored.emit('before_agent_start',{messageType:'user'});
  assert.doesNotMatch(restored.render().join('\n'),/needs_decision/);
  assert.match(restored.render().join('\n'),/Manual/);
});

test('flow timers advance, freeze on cancellation, and clear without resuming finished work', async t=>{
  const h=harness();
  await h.emit('session_start');
  let frame;
  const flow=trackFlow('s1','demo',data=>{frame=data;h.handlers.get(FLOW_PROGRESS)(data);});
  flow.stage('research');
  flow.task('A','explorer','running',{goal:'inspect',dependsOn:[]});
  assert.match(flowLines(frame,80,false,theme,frame.started+12500)[0],/12s/);
  flow.finish('cancelled');
  assert.deepEqual(flowLines(frame,80,false,theme,frame.ended+60000),flowLines(frame,80,false,theme,frame.ended));
  assert.match(h.render()[0],/cancelled/);
  await h.command('clear');
  assert.deepEqual(h.render(),[]);
  const restored=harness(h.entries);
  await restored.emit('session_start');
  assert.deepEqual(restored.render(),[]);
});

test('one compact header and live task details with the actual model, full goal and result', async t=>{
  const h=harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  await h.call({todos:[{content:'Изучить MR',status:'in_progress'},{content:'Итоги',status:'pending'}]});
  const flow=trackFlow('s1','delegate',data=>h.handlers.get(FLOW_PROGRESS)(data));
  flow.stage('analysis');
  const goal='Проверить изменения '+'длинная строка '.repeat(22)+'конец';
  flow.task('correctness','reviewer','running',{goal,dependsOn:[]});
  flow.model('correctness','fixture/model');
  const lines=h.render();
  assert.equal(lines.length,2);
  assert.match(lines[0],/^Todos 0\/2 · Изучить MR · Agents: 1 active/);
  assert.match(lines[1],/reviewer · Проверить.*fixture\/model/);
  assert.doesNotMatch(lines.join(' '),/delegate|correctness|expand/);
  const narrow=h.widgets.get('todo')(tui,theme).render(48);
  assert.match(narrow[1],/reviewer · Проверить/);
  assert.doesNotMatch(narrow[1],/fixture\/model/);
  let overlay,closed=false;
  h.context.ui.custom = fn => { overlay=fn({...tui,terminal:{rows:18}},theme,{},()=>{closed=true;}); };
  await h.shortcuts.get('ctrl+shift+y').handler(h.context);
  const view=()=>overlay.render(64).join('\n');
  assert.match(view(),/Изучить MR/);
  overlay.handleInput('\t');
  assert.match(view(),/correctness · reviewer · running/);
  flow.task('correctness','reviewer','completed',{summary:'Проверено\x1b[31m'});
  flow.finish('completed');
  assert.match(h.render().join(' '),/Итоги.*Last batch completed · \/todos/);
  assert.doesNotMatch(h.render().join(' '),/reviewer/);
  for(let i=0;i<20;i++) overlay.handleInput('\x1b[B');
  assert.match(view(),/конец/);
  assert.match(view(),/Result: Проверено/);
  assert.doesNotMatch(view(),/\x1b\[31m/);
  overlay.handleInput('q');
  assert.ok(closed);
});

test('terminal parent todos do not imply completed reviews; parent follow-up preserves blocked evidence',async t=>{
  const h=harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  const todos=[{content:'Report',status:'completed'}];
  await h.call({todos});
  const flow=trackFlow('s1','delegate',data=>h.handlers.get(FLOW_PROGRESS)(data));
  flow.task('tests','tester','blocked',{summary:'Missing file'});
  flow.task('risk','reviewer','completed',{summary:'Done'});
  flow.finish('partial','Missing file');
  assert.match(h.render().join(' '),/Incomplete review · Agents 1\/2/);
  await h.call({todos,agentFollowup:'Checked a.ts:24; coverage still unknown'});
  assert.match(h.render().join(' '),/Parent follow-up · Agents 1\/2/);
  await h.command('');
  assert.match(h.notices.at(-1).message,/Checked a.ts:24/);
  assert.match(h.notices.at(-1).message,/tester · blocked/);
});

test('a stopped tester does not appear as an incomplete review',async t=>{
  const h=harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  await h.call({todos:[{content:'Verify',status:'in_progress'}]});
  const flow=trackFlow('s1','delegate',data=>h.handlers.get(FLOW_PROGRESS)(data));
  flow.task('e2e','tester','cancelled');
  flow.finish('blocked','Team token budget reached');
  assert.match(h.render().join(' '),/Incomplete testing · Agents 0\/1/);
});

async function monitor(h) {
  const cancelled = [];
  h.pi.events.on(FLOW_CANCEL, data => cancelled.push(data));
  let overlay, closed = false;
  h.context.ui.custom = fn => { overlay = fn({...tui,terminal:{rows:32}},theme,{},()=>{closed=true;}); };
  await h.command('');
  const view = () => overlay.render(80).join('\n');
  const key = input => { overlay.handleInput(input); return view(); };
  view();
  return {cancelled, view, key, closed:()=>closed};
}

test('monitor selects by ID, tracks live tools, files and cumulative usage, and returns to manual tasks', async t => {
  const h = harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  await h.call({todos:[{content:'Manual plan'}]});
  const flow = trackFlow('s1','delegate', data=>h.pi.events.emit(FLOW_PROGRESS,data));
  flow.task('first','explorer','running',{goal:'Find code'});
  flow.task('second','reviewer','running',{goal:'Review changes'});
  const ui = await monitor(h);
  assert.match(ui.view(),/› first/);
  assert.match(ui.key('\x1b[B'), /› second/);
  assert.match(ui.key('\r'),/Agent · second/);
  assert.doesNotMatch(ui.view(),/Manual plan/);
  flow.activity('second','repo_read');
  flow.activity('second','repo_read','src/a.ts');
  flow.activity('second','snapshot_read','src/a.ts');
  flow.tokens('second',20);
  flow.tokens('second',23);
  assert.match(h.render().join('\n'), /snapshot_read src\/a.ts.*43 tok/);
  flow.activity('second','thinking');
  assert.match(ui.view(),/Goal: Review changes/);
  assert.match(ui.view(),/Current: thinking/);
  assert.match(ui.view(),/Recent tools:[\s\S]*repo_read src\/a.ts[\s\S]*snapshot_read src\/a.ts/);
  assert.match(ui.view(),/Files read:[\s\S]*src\/a.ts/);
  assert.match(ui.view(),/Tokens: 43/);
  assert.equal(h.entries.length,1);
  flow.task('second','reviewer','blocked',{summary:'Missing baseline'});
  assert.match(ui.view(),/Reason: Missing baseline/);
  assert.match(ui.key('\x1b'),/Manual plan/);
  assert.match(ui.key('\x1b[A'),/› first/);
  flow.tokens('first',12);
  flow.tokens('first',NaN);
  flow.tokens('first',32);
  assert.match(ui.key('\r'),/Tokens: unknown/);
  flow.task('first','explorer','completed',{summary:'Found it'});
  flow.finish('partial');
  assert.match(ui.view(),/Result: Found it/);
  ui.key('\x1b');
  ui.key('\x1b');
  assert.ok(ui.closed());
  assert.deepEqual(h.entries.at(-1).data.rows[1].filesRead,['src/a.ts']);
  assert.equal(h.entries.at(-1).data.rows[1].history.length,2);
  const restored = harness(h.entries);
  await restored.emit('session_start');
  await restored.command('');
  assert.match(restored.notices.at(-1).message,/Tokens: 43[\s\S]*src\/a.ts[\s\S]*Missing baseline/);
});

test('cancel requires confirmation of the selected live delegate and rechecks the run before emission', async t => {
  const h = harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  const emit = data => h.pi.events.emit(FLOW_PROGRESS,data);
  const flow = trackFlow('s1','delegate',emit);
  flow.task('one','explorer','running');
  flow.task('two','reviewer','running');
  flow.task('three','tester','pending');
  const {key, view, cancelled} = await monitor(h);
  key('\x1b[B');
  assert.match(key('x'),/Cancel two\?/);
  key('n');
  key('x'); key('\x1b');
  assert.deepEqual(cancelled,[]);
  key('\r'); key('x'); key('y');
  const expected = [{session:'s1', started:flow.started, id:'two'}];
  assert.equal(typeof flow.started,'number');
  assert.deepEqual(cancelled,expected);
  key('x'); key('y'); key('\x1b');
  key('\x1b[B'); key('x'); key('y');
  key('\x1b[A'); key('\x1b[A'); key('x');
  flow.task('one','explorer','completed');
  key('y');
  const next = {session:'s1', started:flow.started+1, plan:'delegate', phase:'analysis', rows:[{id:'one',role:'explorer',status:'running'}]};
  emit(next); view();
  assert.match(key('x'),/Cancel one\?/);
  emit({...next,started:next.started+1}); key('y');
  emit({...next,plan:'other'}); view(); key('x'); key('y');
  emit({...next,ended:next.started+1}); view(); key('x'); key('y');
  emit(next); view();
  assert.match(key('x'),/Cancel one\?/);
  h.context.sessionManager.getSessionId = ()=>'s2';
  key('y');
  assert.deepEqual(cancelled,expected);
});

test('tool metadata is bounded, ignores unsafe paths, and cannot change after finish', () => {
  let frame;
  const flow = trackFlow('s1','delegate', data=>{ frame=data; });
  flow.task('read','explorer','running');
  for (let i=0;i<80;i++) flow.activity('read','snapshot_read',`src/f${i}`);
  for (const path of ['../private','/private','a\x1b[31mprivate']) flow.activity('read','repo_read',path);
  flow.activity('read','private\ncommand');
  flow.finish('cancelled');
  assert.equal(frame.rows[0].filesRead.length,64);
  assert.equal(frame.rows[0].history.length,12);
  assert.doesNotMatch(JSON.stringify(frame),/private/);
  const frozen = frame;
  flow.activity('read','repo_read','other');
  flow.tokens('read',123);
  assert.equal(frame,frozen);
});

test('delegate progress accepts sixteen rows with fifteen dependencies, managed progress stays capped at ten', () => {
  const rows = Array.from({length:17}, (_,i)=>({id:String(i),role:'reviewer',status:'pending',dependsOn:Array.from({length:i},(_,j)=>String(j))}));
  const snapshot = (plan, n) => readProgress({session:'s1',plan,phase:'analysis',started:1,rows:rows.slice(0,n)},'s1');
  const delegate = snapshot('delegate',16);
  assert.equal(delegate.rows.length,16);
  assert.deepEqual(delegate.rows[15].dependsOn,rows[15].dependsOn);
  assert.equal(snapshot('delegate',17),undefined);
  assert.equal(snapshot('managed',10).rows.length,10);
  assert.equal(snapshot('managed',11),undefined);
});

test('escalation keeps the original running timestamp and cumulative usage', t => {
  let frame, now = 100;
  t.mock.method(Date,'now',()=>now);
  const flow = trackFlow('s1','delegate', data=>{ frame=data; });
  flow.task('inspect','reviewer','running');
  flow.tokens('inspect',13);
  now += 1000;
  flow.task('inspect','reviewer','running');
  flow.tokens('inspect',7);
  assert.equal(frame.rows[0].started,100);
  assert.equal(frame.rows[0].tokens,20);
});


test('/tasks preserves fresh and reused child identities across live updates and restore',async t=>{
  const h = harness();
  await h.emit('session_start');
  t.after(()=>h.emit('session_shutdown'));
  let frame;
  const tracker = trackFlow('s1','delegate',data=>{frame=data;h.pi.events.emit(FLOW_PROGRESS,data);});
  tracker.task('initial','worker','running');
  tracker.agent('initial','child-3',false);
  tracker.task('initial','worker','completed');
  tracker.task('check','tester','running');
  const ui = await monitor(h);
  tracker.agent('check','child-3',true);
  assert.match(ui.view(),/Child sessions reused on 1\/2 tracked tasks/);
  assert.match(ui.view(),/Child: child-3 · reused/);
  assert.match(ui.view(),/initial · worker · completed · child-3 · new/);
  assert.match(h.render().join('\n'),/child-3 \(reused\)/);
  tracker.task('check','tester','completed');
  tracker.finish('completed');
  const finished = frame;
  tracker.agent('check','late',false);
  assert.equal(frame,finished);
  const restored = harness(h.entries);
  await restored.emit('session_start');
  await restored.commands.get('tasks').handler('',restored.context);
  const text = restored.notices.at(-1).message;
  assert.match(text,/Child: child-3 · new/);
  assert.match(text,/Child: child-3 · reused/);
  assert.match(text,/Tokens: unknown/);
});

test('invalid child IDs and missing reuse flags are not treated as fresh assignments',async()=>{
  let frame;
  const tracker = trackFlow('s1','delegate',data=>{frame=data;});
  tracker.task('check','tester','running');
  for(const id of ['','bad\nname','bad\x1b[2J','bad\u202e','x'.repeat(129)]) {
    tracker.agent('check',id,false);
    assert.equal(frame.rows[0].agent,undefined);
    const saved = readProgress({...frame,rows:[{...frame.rows[0],agent:id,reused:'false'}]},'s1');
    assert.equal(saved.rows[0].agent,undefined);
    assert.equal(saved.rows[0].reused,undefined);
  }
  const h = harness();
  await h.emit('session_start');
  h.pi.events.emit(FLOW_PROGRESS,{...frame,ended:Date.now(),rows:[{...frame.rows[0],agent:'child-A'}]});
  await h.commands.get('tasks').handler('',h.context);
  assert.match(h.notices.at(-1).message,/Child: child-A · reuse unknown/);
});

test('parent lifecycle is distinct from a completed batch and restored task labels', async () => {
  const h=harness(); await h.emit('session_start'); await h.emit('agent_start');
  const todos=[{status:'in_progress',content:'Build',activeForm:'Building'}, {status:'pending',content:'Publish',blockedReason:'CI failed'}];
  await h.call({todos});
  assert.match(h.render()[0],/Running.*Building/);
  await h.emit('agent_end',{messages:[{role:'assistant',stopReason:'stop'}]});
  assert.match(h.render()[0],/Paused · 2 open/);
  assert.doesNotMatch(h.render().join(' '),/Building|•/);
  assert.match(h.render().join(' '),/Publish — CI failed/);
  await h.command('');
  assert.match(h.notices.at(-1).message,/Paused.*\n\[paused\] Build\n\[blocked\] Publish — CI failed/);
  const restored=harness(h.entries); await restored.emit('session_start');
  assert.match(restored.render()[0],/Paused/);
  await h.emit('agent_start'); assert.match(h.render()[0],/Running/);
  await h.emit('agent_end',{messages:[{role:'assistant',stopReason:'aborted'}]});
  await h.command('collapse'); assert.match(h.render()[0],/Interrupted/);
  assert.throws(()=>normalizeTodos([{...todos[0],blockedReason:'wrong'}]),/pending/);
});
