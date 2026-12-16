import assert from 'node:assert/strict';
import { test as nodeTest, type TestContext } from 'node:test';
import { isRouteRequest, route, routeQuestions } from './routing.ts';

const plan = { intent: 'discussion', ambiguous: true, public_hint: 'Public question', task: 'private' };
const apply = { mode: 'apply', allow_public_hint: true, shadow_reviewed: true };
const shadow = { ...apply, mode: 'shadow' };

type Choice = { choice: string; confidence?: number | boolean; probabilities?: Record<string, number> };
interface Answers { intent: Choice; blocker: Choice; difficulty?: { type: string; score: number; confidence?: number } }

function setup(t: TestContext) {
  const env = process.env;
  process.env = { JEV_API_KEY: 'secret', JEV_MODEL:'~typesafe/jev-latest', JEV_URL:'https://demo.invalid/decisions' };
  t.after(() => { process.env = env; });
  const data: { answers: Answers; usage: Record<string, unknown> } = {
    answers: {
      intent: { choice: 'research', confidence: 0.9 },
      blocker: { choice: 'none', confidence: 0.95 },
    },
    usage: { input_tokens: 10, output_tokens: 2, debug: 'private' },
  };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data));
  function request() {
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.ok(options && typeof options.body === 'string');
    return { url, options, body: options.body };
  }
  return { data, fetch, request };
}

function test(name: string, run: (fixture: ReturnType<typeof setup>) => Promise<void>) {
  return nodeTest(name, t => run(setup(t)));
}

test('requires explicit trusted consent, eligibility, valid hint and environment key', async t => {
  for (const [input, policy, expected] of [
    [plan, {}, 'disabled'], [plan, { allow_public_hint: true }, 'disabled'],
    [plan, { ...apply, mode: 'off' }, 'disabled'],
    [{ ...plan, ...apply }, { mode: 'shadow' }, 'no_consent'],
    [plan, { ...apply, allow_public_hint: 1 }, 'no_consent'],
    [{ ...plan, ambiguous: 'true' }, apply, 'not_eligible'],
    [{ ...plan, ambiguous: false }, apply, 'not_eligible'],
    [{ ...plan, public_hint: null }, apply, 'invalid_hint'],
    [{ ...plan, public_hint: ' ' }, apply, 'invalid_hint'],
    [{ ...plan, public_hint: 'x'.repeat(2001) }, apply, 'invalid_hint'],
    [plan, { ...apply, confidence_floor: NaN }, 'invalid_floor'],
  ] as const) {
    // Deliberately pass a non-boolean opt-in from untyped input to verify runtime rejection.
    const [intent, log] = await route(input, policy as Parameters<typeof route>[1]);
    assert.equal(intent, 'discussion');
    assert.equal(log.fallback, expected);
  }
  process.env.JEV_MODEL = 'group/another-judge';
  assert.equal((await route(plan, apply))[1].fallback, 'invalid_model');
  delete process.env.JEV_API_KEY;
  const untrusted = { ...apply, api_key: 'untrusted' };
  const [, log] = await route(plan, untrusted);
  assert.equal(log.fallback, 'missing_key');
  assert.equal(t.fetch.mock.callCount(), 0);
});

test('shadow sends only public hint and logs safe fields', async t => {
  const probs = { research: 0.9, discussion: 0.1 };
  t.data.answers.intent.probabilities = probs;
  const [intent, log] = await route(plan, shadow);
  assert.equal(intent, 'discussion');
  assert.equal(log.proposed, 'research');
  assert.deepEqual(log.probabilities, probs);
  assert.deepEqual(log.usage, { input_tokens: 10, output_tokens: 2 });
  assert.ok(Number.isFinite(log.latency_ms) && log.latency_ms >= 0);
  for (const text of ['private', 'secret', plan.public_hint]) assert.ok(!JSON.stringify(log).includes(text));
  const { url, options, body } = t.request();
  assert.equal(url, 'https://demo.invalid/decisions');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(JSON.parse(body).model, '~typesafe/jev-latest');
  assert.equal(JSON.parse(body).state, plan.public_hint);
  assert.ok(!body.includes('private'));
});

test('one request for blocker and intent; missing confidence is advisory only', async t => {
  const answers: Answers = { intent: { choice: 'research' }, blocker: { choice: 'user_decision' } };
  t.data.answers = answers;
  const [, log] = await route(plan, shadow);
  assert.equal(t.fetch.mock.callCount(), 1);
  const body = JSON.parse(t.request().body);
  assert.deepEqual(Object.keys(body.questions).sort(), ['blocker', 'intent']);
  assert.equal(log.proposed_blocker, 'user_decision');
  assert.equal(log.blocker, 'none');
  assert.equal(log.disagreement, true);
  assert.equal(log.confidence, null);
  assert.equal((await route(plan, apply))[1].fallback, 'low_confidence');
  for (const answer of Object.values(answers)) answer.confidence = 0.9;
  const [intent, reviewed] = await route(plan, apply);
  assert.equal(intent, 'discussion');
  assert.equal(reviewed.blocker, 'user_decision');
});

test('apply requires trusted prior shadow review', async () => {
  const input = { ...plan, shadow_reviewed: true };
  const [intent, log] = await route(input, { ...apply, shadow_reviewed: false });
  assert.equal(intent, 'discussion');
  assert.equal(log.fallback, 'shadow_required');
  const [selected, reviewed] = await route(input, apply);
  assert.equal(selected, 'research');
  assert.equal(reviewed.selected, selected);
  assert.equal(reviewed.fallback, null);
});

test('never switch to or from privileged intents', async t => {
  const readOnly = ['discussion', 'research'];
  const intents = [...readOnly, 'change', 'verify'];
  for (const source of intents) {
    for (const choice of intents) {
      t.data.answers.intent.choice = choice;
      const [intent] = await route({ ...plan, intent: source }, apply);
      assert.equal(intent, readOnly.includes(source) && readOnly.includes(choice) ? choice : source);
    }
  }
});

test('invalid and uncertain answers leave the plan unchanged', async t => {
  for (const [choice, confidence] of [['unknown', 0.99], ['constructor', 1], ['research', true],
    ['research', 1.2], ['research', NaN], ['research', 0.59]] as const) {
    t.data.answers.intent = { choice, confidence };
    const [intent, log] = await route(plan, apply);
    assert.equal(intent, 'discussion');
    assert.ok(log.fallback);
  }
  t.data.answers.intent.probabilities = { private: 1 };
  assert.equal((await route(plan, apply))[1].fallback, 'invalid_response');
});

test('reject malformed or oversized responses, redirects and network errors', async t => {
  for (const raw of ['not JSON', JSON.stringify(t.data) + ' '.repeat(65536)]) {
    t.fetch.mock.mockImplementationOnce(async () => new Response(raw));
    assert.equal((await route(plan, apply))[1].fallback, 'invalid_response');
  }
  t.fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 307 }));
  assert.equal((await route(plan, apply))[1].fallback, 'request_failed');
  t.fetch.mock.mockImplementationOnce(async () => { throw new Error('secret'); });
  const [intent, log] = await route(plan, apply);
  assert.equal(intent, 'discussion');
  assert.equal(log.fallback, 'request_failed');
  assert.ok(!JSON.stringify(log).includes('secret'));
});

test('a configured host threshold independently gates difficulty without changing the route', async t => {
  const limits = {mode:'on', threshold:0.85, timeoutMs:750} as const;
  const policy = {...apply, rate_difficulty:true};
  t.data.answers.difficulty = {type:'score', score:3, confidence:0.8};
  const [selected, log] = await route(plan, policy, limits);
  assert.equal(selected, 'research');
  assert.equal(log.proposed_difficulty, 3);
  assert.equal(log.difficulty, null);
  t.data.answers.difficulty.confidence = 0.9;
  assert.equal((await route(plan, policy, limits))[1].difficulty, 3);
});

test('difficulty shares the single authorized call and cannot apply in shadow', async t => {
  t.data.answers.difficulty = {type:'score', score:2.4};
  const [, audit] = await route(plan, {...shadow, rate_difficulty:true});
  assert.equal(t.fetch.mock.callCount(), 1);
  assert.equal(audit.proposed_difficulty, 2.4);
  assert.equal(audit.difficulty, undefined);
  const payload = JSON.parse(t.request().body);
  assert.equal(payload.questions.difficulty.type, 'score');
  const [, active] = await route(plan, {...apply, rate_difficulty:true});
  assert.equal(active.difficulty, 2.4);
  t.data.answers.difficulty.score = 7;
  assert.equal((await route(plan, {...apply, rate_difficulty:true}))[1].difficulty, null);
});

nodeTest('IPC accepts only bounded public hints and fixed routing questions', () => {
  const state = {public_hint:plan.public_hint};
  const questions = routeQuestions(false);
  for (const set of [questions, routeQuestions(true), routeQuestions(false,true)]) {
    assert.ok(isRouteRequest({state, questions:set}));
  }
  for (const request of [null, {state, questions, images:[]}, {state:{...state,private:'secret'},questions},
    {state:{public_hint:' '},questions}, {state:{public_hint:'x'.repeat(2001)},questions},
    {state,questions:routeQuestions(true,true)}, {state,questions:{...questions,intent:{...questions.intent,instructions:'altered'}}}]) {
    assert.equal(isRouteRequest(request),false);
  }
});

nodeTest('Pi defaults only consenting ambiguous hints to a shadow Q80 request', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process,'send');
  t.after(() => {
    if (descriptor) Object.defineProperty(process,'send',descriptor);
    else Reflect.deleteProperty(process,'send');
  });
  const messages: unknown[] = [];
  Object.defineProperty(process,'send',{configurable:true,value:(message:unknown) => {
    messages.push(message);
    queueMicrotask(() => process.emit('message',{classifier:'flant/jev',answers:{
      ordinal:{type:'choice',choice:'easy',confidence:0.6,probabilities:{trivial:0,easy:0.6,medium:0.2,hard:0.2,expert:0}},
      intent:{choice:'research',confidence:1},blocker:{choice:'user_decision',confidence:1},
    }},undefined));
  }});
  const consent = {allow_public_hint:true};
  await route(plan,{});
  await route(plan,{allow_public_hint:false});
  await route(plan,{...consent,mode:'off'});
  await route(plan,consent,{mode:'off',threshold:0.8,timeoutMs:1000});
  await route({...plan,ambiguous:false},consent);
  assert.equal(messages.length,0);
  const [selected,audit] = await route(plan,consent);
  assert.deepEqual(messages,[{classify:{state:{public_hint:plan.public_hint},questions:routeQuestions(false,true)}}]);
  assert.equal(selected,'discussion');
  assert.equal(audit.mode,'shadow');
  assert.equal(audit.blocker,'none');
  assert.equal(audit.proposed_blocker,'user_decision');
  assert.equal(audit.proposed_difficulty,1.5);
  assert.equal(audit.difficulty,undefined);
});

nodeTest('IPC sends one public request and never retries low intent or blocker confidence', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process,'send');
  t.after(() => {
    if (descriptor) Object.defineProperty(process,'send',descriptor);
    else Reflect.deleteProperty(process,'send');
  });
  const messages: unknown[] = [];
  const limits = {mode:'on' as const,threshold:0.85,timeoutMs:1000};
  let intent = 0.8, blocker = 1;
  Object.defineProperty(process,'send',{configurable:true,value:(message:unknown) => {
    messages.push(message);
    queueMicrotask(() => process.emit('message',{answers:{intent:{choice:'research',confidence:intent},
      blocker:{choice:'user_decision',confidence:blocker}}},undefined));
  }});
  await route(plan,{...apply,allow_public_hint:false},limits);
  await route({...plan,ambiguous:false},apply,limits);
  await route(plan,apply,{...limits,mode:'off'});
  assert.equal(messages.length,0);
  for ([intent,blocker] of [[0.8,1],[1,0.8]]) {
    const [selected,audit] = await route(plan,apply,limits);
    assert.equal(selected,'discussion');
    assert.equal(audit.fallback,'low_confidence');
    assert.equal(audit.blocker,'none');
  }
  assert.deepEqual(messages,Array(2).fill({classify:{state:{public_hint:plan.public_hint},questions:routeQuestions(false)}}));
});
