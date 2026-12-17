import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTasks, runTasks, type Task } from '../extensions/orchestrator/graph.ts';
import { runTeam } from '../extensions/orchestrator/team.ts';
import { ladderFor, parsePresets } from '../flow/ladder.ts';

const team = {files:{},brief:'review',write:[],ladder:ladderFor({model_preset:'current'})};
const answer = (value:unknown) => ({reply:JSON.stringify(value),usage:{window_growth:null,uncached_input:0,cached_input:0,cache_write:0,output:0,cost:null,seconds:0}});

const task = (id: string, dependsOn: string[] = []): Task => ({
  id, role: 'explorer', goal: `Inspect: "${id}"`, dependsOn, write: [],
});
const parse = (input: unknown, writable: string[] = []) => parseTasks(JSON.stringify(input), writable);
const signal = () => new AbortController().signal;

test('strict JSON, exact fields, bounded graph, IDs and goals', () => {
  const one = task('a_1-b');
  const eight = Array.from({length: 8}, (_, i) => task(`t${i}`));
  assert.deepEqual(parse(eight), eight);
  const nine = [...eight,task('extra')];
  assert.deepEqual(parseTasks(JSON.stringify(nine), [], 9), nine);
  assert.throws(() => parseTasks(JSON.stringify(eight), [], 7), /1 to 7/);
  for (const limit of [0, NaN, 1.5, Infinity]) assert.throws(() => parseTasks(JSON.stringify([one]), [], limit), /task limit/);
  assert.deepEqual(parse([one]), [one]);
  for (const input of [[], [...eight, one], one, null, [null], ['a'], [{...one, extra: true}],
    [{...one, write: undefined}], [{...one, role: 'manager'}], [{...one, dependsOn: 'a'}],
    [{...one, write: null}], [{...one, dependsOn: [1]}], [one, one]]) assert.throws(() => parse(input));
  for (const id of ['', 'a/b', 'a b', 'x'.repeat(65), 1]) assert.throws(() => parse([{...one, id}]));
  for (const goal of ['  ', 'a\0b', 'x'.repeat(2001), false]) assert.throws(() => parse([{...one, goal}]));
  const json = JSON.stringify([one]);
  for (const reply of ['```json\n' + json + '\n```', json + ' text', json.replace('{', '{"id":"other",')]) {
    assert.throws(() => parseTasks(reply, []));
  }
});

test('forward edges are valid but missing, repeated and cyclic dependencies are not', () => {
  const valid = [task('end', ['a', 'b']), task('a', ['root']), task('b', ['root']), task('root')];
  assert.deepEqual(parse(valid), valid);
  assert.throws(() => parse([task('a', ['b'])]), /Missing/);
  assert.throws(() => parse([task('a'), task('b', ['a', 'a'])]), /duplicate/);
  assert.throws(() => parse([task('a', ['a'])]), /cycle/);
  assert.throws(() => parse([task('ok'), task('a', ['b']), task('b', ['c']), task('c', ['a'])]), /cycle/);
});

test('only workers own writes and each writable path has exactly one owner', () => {
  const worker = (id: string, ...write: string[]) => ({...task(id), role: 'worker', write});
  const writable = ['a', 'b', 'c'];
  const tasks = [worker('w1', 'c', 'a'), worker('w2', 'b'), {...task('check', ['w1', 'w2']), role: 'tester'}];
  assert.deepEqual(parse(tasks, writable), tasks);
  assert.deepEqual(writable, ['a', 'b', 'c']);
  for (const role of ['explorer', 'reviewer', 'tester']) {
    assert.throws(() => parse([{...worker('w', 'a'), role}], ['a']));
    assert.equal(parse([{...task('q'), role}])[0].role, role);
  }
  assert.throws(() => parse([worker('w')]));
  assert.throws(() => parse([worker('w', 'a')]));
  assert.throws(() => parse([task('q')], ['a']));
  assert.throws(() => parse([worker('w', 'a')], writable));
  assert.throws(() => parse([worker('w', 'a', 'a')], ['a']));
  assert.throws(() => parse([worker('x', 'a'), worker('y', 'a')], ['a']));
  assert.throws(() => parse([worker('w', 'a', 'b', 'c', 'd')], writable));
});

test('runs at most three tasks and dispatches newly ready work without a batch barrier', {timeout: 2000}, async () => {
  const tasks = [task('join', ['left', 'right']), task('left', ['root']), task('right', ['root']),
    task('root'), task('slow'), task('slower'), task('extra')];
  const gates = new Map(tasks.map(t => [t.id, Promise.withResolvers<void>()]));
  const started = new Map(tasks.map(t => [t.id, Promise.withResolvers<void>()]));
  const seen = new Map<string, Map<string, string | undefined>>();
  let active = 0, peak = 0;
  const done = runTasks<string | undefined>(tasks, async ({id}, deps) => {
    peak = Math.max(peak, ++active);
    seen.set(id, deps);
    started.get(id)!.resolve();
    await gates.get(id)!.promise;
    active--;
    return id === 'root' ? undefined : id;
  }, signal());
  assert.deepEqual([...seen.keys()], ['root', 'slow', 'slower']);
  gates.get('root')!.resolve();
  await started.get('left')!.promise;
  assert.deepEqual([...seen.get('left')!], [['root', undefined]]);
  gates.get('left')!.resolve();
  await started.get('right')!.promise;
  assert.equal(seen.has('join'), false);
  gates.get('right')!.resolve();
  await started.get('join')!.promise;
  assert.deepEqual([...seen.get('join')!], [['left', 'left'], ['right', 'right']]);
  for (const gate of gates.values()) gate.resolve();
  const results = await done;
  assert.equal(peak, 3);
  assert.equal(active, 0);
  assert.equal(results.size, tasks.length);
  assert.equal(results.get('join'), 'join');
});

test('first error cancels siblings, waits for cleanup and never retries or starts more work', async () => {
  const first = new Error('test failed');
  const started: string[] = [];
  const cleaned: string[] = [];
  const caller = signal();
  const done = runTasks([task('a'), task('b'), task('c'), task('d'), task('e', ['b'])], async ({id}, _, stop) => {
    started.push(id);
    if (id === 'a') throw first;
    await new Promise<void>(resolve => stop.addEventListener('abort', () => resolve(), {once: true}));
    await new Promise<void>(resolve => setImmediate(resolve));
    cleaned.push(id);
    if (id === 'b') throw new Error('secondary failure');
  }, caller);
  await assert.rejects(done, error => error === first);
  assert.equal(caller.aborted, false);
  assert.deepEqual(started, ['a', 'b', 'c']);
  assert.deepEqual(cleaned.sort(), ['b', 'c']);
});

test('external cancellation before and during execution, then an independent invocation', async () => {
  const tasks = [task('a'), task('b', ['a'])];
  const controller = new AbortController();
  const reason = new Error('stop');
  const calls: string[] = [];
  const run = async ({id}: Task, _: Map<string, string>, stop: AbortSignal) => {
    calls.push(id);
    await new Promise<void>(resolve => stop.addEventListener('abort', () => resolve(), {once: true}));
    return id;
  };
  const done = runTasks(tasks, run, controller.signal);
  controller.abort(reason);
  await assert.rejects(done, error => error === reason);
  await assert.rejects(runTasks(tasks, run, controller.signal), error => error === reason);
  assert.deepEqual(calls, ['a']);
  const results = await runTasks(tasks, async ({id}) => id, signal());
  assert.deepEqual([...results], [['a', 'a'], ['b', 'b']]);
});


test('session limits constrain independent agents without changing the graph', async () => {
  for (const limit of [1,2]) {
    let peak = 0, active = 0;
    const result = await runTasks([task('a'),task('b'),task('c')],async t=>{
      peak = Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      return t.id;
    },signal(),limit);
    assert.equal(result.size,3);
    assert.equal(peak,limit);
  }
  await assert.rejects(runTasks([],async()=>{},signal(),4),/concurrency/);
});

test('managed plans still abort and settle siblings on invalid replies without synthesis', {timeout:2000}, async()=>{
  const last = new Map<string,string>();
  const calls:string[] = [];
  const result = await runTeam({seconds:120,token:'token',role:'research',prompt:'review'},team,signal(),
    async (stage,stop)=>{
      calls.push(stage.taskId!);
      if(stage.taskId==='@plan') return answer([task('A'),task('B'),task('C',['A'])]);
      if(stage.taskId==='A') return answer(null);
      return new Promise<never>((_,reject)=>stop.addEventListener('abort',()=>reject(stop.reason),{once:true}));
    },(id,_role,status)=>last.set(id,status));
  assert.equal(result.teamStop?.reason,'A: Invalid agent response');
  assert.equal(last.get('A'),'failed');
  assert.equal(last.get('B'),'cancelled');
  assert.deepEqual(calls,['@plan','A','B']);
  assert.equal(result.findings,undefined);
});


test('delegate skips only failed branches, keeps independent findings and never retries', {timeout:2000}, async()=>{
  const tasks = [task('last',['join']), task('join',['A','B']), task('A'), task('B'), task('C',['B']), task('D')];
  const calls:string[] = [];
  const progress = new Map<string,string>();
  const files = {'big.txt':'x'.repeat(70000)+'evidence'};
  const result = await runTeam({seconds:120,tasks},{...team,files},signal(),async (stage,stop,tools)=>{
    calls.push(stage.taskId!);
    assert.match(stage.prompt,/"required"/);
    assert.match(stage.prompt,/snapshot_search before paged reads/);
    const read = tools?.find(tool=>tool.name==='snapshot_read');
    assert.ok(read);
    const page = await read.execute('id',{path:'big.txt',offset:70000},stop,undefined,{} as Parameters<typeof read.execute>[4]);
    assert.match(JSON.stringify(page.content),/evidence/);
    if(stage.taskId==='A') return answer({status:'needs_decision',summary:'Which release?',required:'  Release number  '});
    if(stage.taskId==='B') await new Promise(resolve=>setImmediate(resolve));
    if(stage.taskId==='C') assert.deepEqual(JSON.parse(stage.prompt.split('\n').at(-1)!).findings,{B:'B findings'});
    assert.equal(stop.aborted,false);
    return answer({status:'done',summary:stage.taskId+' findings'});
  },(id,_role,state)=>progress.set(id,state),2);
  assert.deepEqual(calls,['A','B','D','C']);
  assert.deepEqual(result.findings,['B','C','D'].map(id=>({id,summary:id+' findings'})));
  assert.deepEqual(result.teamStop,{state:'needs_decision',reason:'Which release?'});
  assert.deepEqual(result.issues,[
    {id:'last',status:'skipped',reason:'Dependency did not complete: join'},
    {id:'join',status:'skipped',reason:'Dependency did not complete: A'},
    {id:'A',status:'needs_decision',reason:'Which release?',required:'Release number'},
  ]);
  assert.equal(result.children.length,4);
  assert.equal(progress.get('last'),'blocked');
  assert.equal(progress.get('C'),'completed');
});

test('delegate reports each independent error separately without leaking exceptions', async()=>{
  const tasks = ['invalid','exception','blocked','done'].map(id=>task(id));
  const result = await runTeam({seconds:120,tasks},team,signal(),async stage=>{
    if(stage.taskId==='invalid') return {...answer(null),reply:'invalid'};
    if(stage.taskId==='exception') throw new Error('private data');
    if(stage.taskId==='blocked') return answer({status:'blocked',summary:'Missing file',required:{secret:true}});
    return answer({status:'done',summary:'OK'});
  },()=>{},1);
  assert.deepEqual(result.findings,[{id:'done',summary:'OK'}]);
  assert.deepEqual(result.teamStop,{state:'blocked',reason:'invalid: Invalid agent response'});
  assert.deepEqual(result.issues,[
    {id:'invalid',status:'failed',reason:'Invalid agent response'},
    {id:'exception',status:'failed',reason:'Agent execution failed'},
    {id:'blocked',status:'blocked',reason:'Missing file'},
  ]);
});

for (const name of ['AbortError','TimeoutError']) test('delegate settles active work and stops dispatch on '+name,{timeout:2000},async()=>{
  const controller = new AbortController();
  const tasks = [task('done'),task('active'),task('pending')];
  const calls:string[] = [];
  let settled = false;
  const result = await runTeam({seconds:120,tasks},team,controller.signal,async (stage,stop)=>{
    calls.push(stage.taskId!);
    if(stage.taskId==='done') return answer({status:'done',summary:'evidence'});
    controller.abort(new DOMException('stop',name));
    await new Promise(resolve=>setImmediate(resolve));
    settled = true;
    stop.throwIfAborted();
    return answer(null);
  },()=>{},1);
  assert.ok(settled);
  assert.deepEqual(calls,['done','active']);
  assert.deepEqual(result.findings,[{id:'done',summary:'evidence'}]);
  const reason = name==='TimeoutError' ? 'Time limit reached' : 'Cancelled';
  assert.deepEqual(result.issues,['active','pending'].map(id=>({id,status:'cancelled',reason})));
});


const ladder = ladderFor({model_preset:'mixed'},undefined,undefined,parsePresets({mixed:[
  {model:'first/small',from:0},{model:'openai/large',from:1.75},{model:'third/full',from:2.9},
]}));
const insufficient = {status:'insufficient_skill',summary:'Found the parser. Need help with nesting.'};

test('one delegate handoff uses the next custom threshold, preserves inputs and exposes only final review fields',async()=>{
  const tasks = [task('start'),task('review',['start']),task('end',['review'])];
  const calls:Parameters<Parameters<typeof runTeam>[3]>[0][] = [];
  const guidance = 'Report observations with line numbers';
  const turns = (t:Task) => t.id==='review' ? 11 : 3;
  const result = await runTeam({seconds:120,tasks},{...team,ladder,guidance,turns},signal(),async spec=>{
    calls.push(spec);
    if(spec.taskId==='start') return answer({status:'done',summary:'base',reviewed:false});
    if(spec.taskId==='end') return answer({status:'done',summary:'finish'});
    if(!spec.escalatedFrom) return answer({...insufficient,observations:['discard me']});
    return answer({status:'done',summary:'final',observations:[{line:7}],reviewed:null});
  },()=>{});
  assert.deepEqual(calls.map(s=>s.taskId),['start','review','review','end']);
  assert.deepEqual(calls.map(s=>s.toolTurns),[3,11,11,3]);
  assert.ok(calls.every(s=>s.prompt.includes(guidance) && s.prompt.includes('at most '+s.toolTurns+' tool turns')));
  assert.match(calls[1].prompt,/Start with the supplied evidence/);
  assert.equal(calls[1].provider_model,'small');
  assert.equal(calls[2].escalatedFrom,'first/small');
  assert.equal(calls[2].difficulty,1.75);
  assert.equal(calls[2].customPreset,'mixed');
  assert.equal(calls[2].provider,'openai');
  assert.equal(calls[2].subscription_model,'large');
  assert.equal(calls[2].provider_model,undefined);
  const payload = (i:number) => JSON.parse(calls[i].prompt.split('\n').at(-1)!);
  assert.deepEqual(payload(2),{...payload(1),handoff:insufficient.summary});
  assert.deepEqual(payload(2).findings,{start:'base'});
  assert.deepEqual(payload(3),{task:tasks[2],findings:{review:'final'}});
  assert.equal(result.children.length,4);
  assert.deepEqual(result.issues,[]);
  assert.deepEqual(result.findings,[{id:'start',summary:'base',reviewed:false},
    {id:'review',summary:'final',observations:[{line:7}],reviewed:null},{id:'end',summary:'finish'}]);
});

test('escalation stops after one step and never retries errors, malformed replies, duplicates or unavailable steps',async()=>{
  const duplicate = ladderFor({model_preset:'dup'},undefined,undefined,parsePresets({dup:['a/basic','a/basic','a/strong']}));
  const catalog = ladderFor({model_preset:'sample'},{provider:'example',ladders:{sample:['one','two','three'].map(id=>({id,usd_per_million:null}))}});
  for (const [route,scenario,expected] of [
    [ladder,'exhausted',2],[ladder,'provider',1],[ladder,'bad',1],[ladder,'blocked',1],
    [duplicate,'same',1],[team.ladder,'single',1],[catalog,'override',1],[catalog,'exhausted',2],
  ] as const) {
    const calls:string[] = [];
    const result = await runTeam({seconds:120,tasks:[task('A')]},{...team,ladder:route},signal(),async spec=>{
      calls.push(spec.provider_model ?? spec.subscription_model ?? 'current');
      if(scenario==='provider') throw new Error('Model request failed');
      if(scenario==='bad') return answer({...insufficient,summary:' '});
      if(scenario==='blocked') return answer({...insufficient,status:'blocked'});
      if(scenario==='override') return {...answer(insufficient),usage:{...answer(null).usage,model:'example/two'}};
      return answer(insufficient);
    },()=>{});
    assert.equal(calls.length,expected,scenario);
    if(route===catalog && expected===2) assert.deepEqual(calls,['one','two']);
    assert.equal(result.teamStop?.state,'blocked');
    assert.equal(result.issues?.length,1);
    assert.deepEqual(result.findings,[]);
  }
});

test('managed work does not escalate, forward review fields or apply delegate hooks',async()=>{
  for(const status of ['done','insufficient_skill']) {
    const calls:string[] = [];
    const result = await runTeam({seconds:120,token:'token',role:'research',prompt:'inspect'},
      {...team,ladder,taskSignal:()=>AbortSignal.abort(),guidance:'delegate only',turns:()=>10},signal(),async spec=>{
        calls.push(spec.taskId!);
        assert.equal(spec.toolTurns,undefined);
        assert.doesNotMatch(spec.prompt,/delegate only|insufficient_skill|private review/);
        if(spec.taskId==='@plan') return answer([task('A')]);
        return answer({status,summary:'base',observations:['private review'],reviewed:true});
      },()=>{});
    assert.deepEqual(calls,status==='done' ? ['@plan','A','@synthesis'] : ['@plan','A']);
    assert.equal(result.teamStop?.state,status==='done' ? undefined : 'blocked');
  }
});

test('per-task cancellation skips descendants, settles the cancelled child and leaves sibling work alone', {timeout:2000},async()=>{
  const local = new AbortController();
  const tasks = [task('active'),task('never'),task('dependent',['active']),task('other')];
  const calls:string[] = [];
  const taskSignal = (id:string) => id==='never' ? AbortSignal.abort() : id==='active' ? local.signal : signal();
  const result = await runTeam({seconds:120,tasks},{...team,ladder,taskSignal},signal(),async (spec,stop)=>{
    calls.push(spec.taskId!);
    if(spec.taskId==='active') {
      local.abort();
      assert.ok(stop.aborted);
      return answer(insufficient);
    }
    stop.throwIfAborted();
    return answer({status:'done',summary:'ok'});
  },()=>{});
  assert.deepEqual(calls,['active','other']);
  assert.deepEqual(result.issues?.map(i=>[i.id,i.status]),[['active','cancelled'],['never','cancelled'],['dependent','skipped']]);
  assert.deepEqual(result.findings,[{id:'other',summary:'ok'}]);
});

test('only isolated graphs may run four or five agents concurrently',async()=>{
  const tasks = Array.from({length:8},(_,i)=>task('a'+i));
  const policy = {failed(){},skipped(){}};
  for(const limit of [4,5]) {
    let peak = 0, active = 0;
    const reports = await runTasks(tasks,async()=>{
      peak = Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
    },signal(),limit,policy);
    assert.equal(reports.size,8);
    assert.equal(peak,limit);
    await assert.rejects(runTasks(tasks,async()=>{},signal(),limit),/concurrency/);
  }
  for(const limit of [0,1.5,6,NaN]) await assert.rejects(runTasks(tasks,async()=>{},signal(),limit,policy),/concurrency/);
});

test('briefs stay task-local and do not inflate routing for simple goals',async()=>{
  const tasks=[{...task('file'),goal:'Where is the parser?'},{...task('risk'),goal:'Review migration risks'}];
  const briefs=new Map([['file',{acceptance:'cite the definition',evidence:'migration report'}]]);
  const calls=new Map<string,string>();
  await runTeam({tasks,seconds:60},{...team,briefs,ladder},signal(),async spec=>{
    calls.set(spec.taskId!,spec.prompt);
    return answer({status:'done',summary:'ok'});
  },()=>{});
  assert.match(calls.get('file')!,/cite the definition/);
  assert.match(calls.get('file')!,/Start with the supplied evidence/);
  assert.doesNotMatch(calls.get('file')!,/Check prior results/);
  assert.match(calls.get('risk')!,/Check prior results/);
  assert.match(calls.get('risk')!,/Choose your method independently/);
  assert.doesNotMatch(calls.get('risk')!,/cite the definition/);
});

test('native evidence reaches findings and direct dependencies only; blocked evidence stays on the issue', async () => {
  const evidence = { revision:'a'.repeat(40), changes:['src/index.ts'], checks:['node --test test/index.ts: exit 0'],
    artifacts:['report.txt'], failedApproaches:['stale fixture'], remaining:['review'], risks:['portability'] };
  const tasks:Task[] = [{...task('start'),role:'worker'},{...task('middle',['start']),role:'tester'},task('end',['middle']),{...task('blocked'),role:'worker'}];
  const prompts = new Map<string,string>();
  const result = await runTeam({tasks,seconds:60},{...team,nativeAccess:new Map()},signal(),async spec => {
    prompts.set(spec.taskId!, spec.prompt);
    if (spec.taskId === 'blocked') return answer({status:'needs_decision',summary:'partial',required:'access',evidence});
    return answer({status:'done',summary:'finished',evidence:spec.taskId === 'start' ? evidence : undefined});
  },()=>{});
  assert.deepEqual(result.findings,[{id:'start',summary:'finished',evidence},{id:'middle',summary:'finished'},{id:'end',summary:'finished'}]);
  assert.deepEqual(result.issues,[{id:'blocked',status:'needs_decision',reason:'partial',required:'access',evidence}]);
  const payload = (id:string) => JSON.parse(prompts.get(id)!.split('\n').at(-1)!);
  assert.deepEqual(payload('middle').findings,{start:'finished'});
  assert.deepEqual(payload('middle').evidence,{start:evidence});
  for (const id of ['start','end','blocked']) assert.equal(payload(id).evidence,undefined);
  assert.match(prompts.get('start')!,/Edits are live/);
  assert.match(prompts.get('middle')!,/Run required checks/);
  assert.match(prompts.get('middle')!,/Check the candidate revision independently/);
  assert.match(prompts.get('middle')!,/Optional evidence:.*failedApproaches/);
  assert.match(prompts.get('end')!,/Read only\. Never run commands or edit files/);
  assert.match(prompts.get('end')!,/Omit evidence/);
});

test('native reports release dependencies with only independently valid evidence', async () => {
  const tasks:Task[] = [{...task('first'),role:'worker'},task('next',['first'])];
  const large = Array(8).fill('я'.repeat(512));
  for (const evidence of [null, [], {}, {extra:['data']}, {revision:'HEAD'}, {changes:'file'}, {checks:[false]},
    {checks:[' ']}, {changes:['a\nb']}, {remaining:['x'.repeat(513)]}, {artifacts:Array(9).fill('a')}, {risks:large}]) {
    const result = await runTeam({tasks,seconds:60},{...team,nativeAccess:new Map()},signal(),
      async spec => answer({status:'done',summary:'ok',evidence:spec.taskId==='first'?evidence:undefined}),()=>{});
    assert.deepEqual(result.findings,[{id:'first',summary:'ok',evidenceOmitted:true},{id:'next',summary:'ok'}]);
    assert.deepEqual(result.formats?.get('first'),{format:'json',evidenceOmitted:true});
  }
  const kept={changes:['src/app.ts'],remaining:['review']};
  const report=JSON.stringify({status:'done',summary:'saved',evidence:{...kept,checks:large,revision:'HEAD',unknown:true}});
  for(const fence of ['```JSON\r\n','```\n']) {
    let forwarded:unknown;
    const result=await runTeam({tasks,seconds:60},{...team,nativeAccess:new Map()},signal(),async spec=>{
      if(spec.taskId==='first') return {...answer(null),reply:fence+report+'\r\n```'};
      forwarded=JSON.parse(spec.prompt.split("\n").at(-1)!).evidence;
      return answer({status:'done',summary:'checked'});
    },()=>{});
    assert.deepEqual(result.formats?.get('first'),{format:'fenced',evidenceOmitted:true});
    assert.deepEqual(result.findings,[{id:'first',summary:'saved',evidence:kept,evidenceOmitted:true},{id:'next',summary:'checked'}]);
    assert.deepEqual(forwarded,{first:kept});
  }
});

test('unverified native prose and oversized summaries block descendants without replay',async()=>{
  const tasks=[task('a'),task('b',['a']),task('c',['b'])];
  const done=JSON.stringify({status:'done',summary:'claimed'});
  for(const reply of ['finished\n\u001b[31m'+done,'```json\n'+done+'\n```\nmore',JSON.stringify({status:'done',summary:'x'.repeat(4001)}),
    JSON.stringify({status:'unknown',summary:'claimed'}),JSON.stringify({status:'done',summary:' '})]) {
    const calls:string[]=[];
    const result=await runTeam({tasks,seconds:60},{...team,nativeAccess:new Map()},signal(),async spec=>{
      calls.push(spec.taskId!);
      return {...answer(null),reply};
    },()=>{});
    assert.deepEqual(calls,['a']);
    assert.deepEqual(result.formats?.get('a'),{format:'unverified'});
    assert.deepEqual(result.findings,[]);
    assert.deepEqual(result.issues?.map(i=>i.status),['blocked','skipped','skipped']);
    const reason=result.issues![0].reason;
    assert.match(reason,/Unverified report.*clarify without repeating work/);
    assert.doesNotMatch(reason,/[\p{Cc}\p{Cf}]/u);
    if(reply.length>4000) assert.ok(reason.endsWith(' '+'x'.repeat(3500)));
  }
});

test('snapshot replies require bare JSON and ignore native evidence',async()=>{
  const done=JSON.stringify({status:'done',summary:'ok'});
  for(const reply of ['```json\n'+done+'\n```','result: '+done]) {
    const result=await runTeam({tasks:[task('first'),task('next',['first'])],seconds:60},team,signal(),
      async()=>({...answer(null),reply}),()=>{});
    assert.equal(result.formats?.size,0);
    assert.deepEqual(result.issues?.map(i=>i.status),['failed','skipped']);
    assert.equal(result.issues?.[0].reason,'Invalid agent response');
  }
  const snapshot = await runTeam({tasks:[task('snapshot')],seconds:60},team,signal(),
    async () => answer({status:'done',summary:'ok',evidence:{checks:['unverified']}}),()=>{});
  assert.deepEqual(snapshot.findings,[{id:'snapshot',summary:'ok'}]);
});

test('pins apply per task including zero, use the matching tier and suppress automatic escalation', async () => {
  const tasks = [{...task('low'),goal:'Review migration risks'},task('mid'),task('high')];
  const pinned = new Map([['low',0],['mid',1.75],['high',3]]);
  const calls = new Map<string,unknown[]>();
  const result = await runTeam({tasks,seconds:60},{...team,ladder,pinned,nativeAccess:new Map()},signal(),async spec=>{
    calls.set(spec.taskId!,[spec.difficulty,spec.tier,spec.provider_model ?? spec.subscription_model]);
    return answer(insufficient);
  },()=>{});
  assert.deepEqual(calls.get('low'),[0,'weak','small']);
  assert.deepEqual(calls.get('mid'),[1.75,'medium','large']);
  assert.deepEqual(calls.get('high'),[3,'strong','full']);
  assert.equal(result.children.length,3);
  assert.deepEqual(result.issues?.map(issue=>issue.status),['blocked','blocked','blocked']);
});

test('runTeam serializes tasks for the same root while allowing other roots to run', async () => {
  const tasks = [task('first'),task('second'),task('other')];
  const rootKey = (t:Task) => t.id === 'other' ? 'b' : 'a';
  const order:string[] = [];
  const result = await runTeam({tasks,seconds:60},{...team,rootKey,nativeAccess:new Map()},signal(),async spec=>{
    order.push(spec.taskId!);
    await new Promise(resolve => setImmediate(resolve));
    order.push('done:'+spec.taskId);
    return answer({status:'done',summary:'ok'});
  },()=>{});
  assert.equal(result.findings?.length,3);
  assert.ok(order.indexOf('other') < order.indexOf('done:first'));
  assert.ok(order.indexOf('second') > order.indexOf('done:first'));
});
