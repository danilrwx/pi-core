import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { jiti } from './host.mjs';

const { siftPreview, siftPath } = await jiti.import('../extensions/output/sift.ts');
const { default: filter } = await jiti.import('../extensions/output/filter.ts');
const { originalStore } = await jiti.import('../extensions/output/originals.ts');
const raw = JSON.stringify(Array.from({length:300},(_,i)=>({id:i,status:'ready'})))+'\n';
// A non-tabular document exercises the fallback, not the local table filter.
const command = 'cat pods.yaml';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'pi-sift-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  mkdirSync(join(dir,'bin'));
  t.after(()=>{
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir,{recursive:true,force:true});
  });
  const install = (opt={})=>{
    const reply = {version:1,encoding:'text-lines-v1',text:'encoded',input_tokens:1000,output_tokens:500,...opt};
    writeFileSync(siftPath(), '#!'+process.execPath+'\n'+[
      "const fs=require('fs'), input=fs.readFileSync(0,'utf8');",
      "fs.appendFileSync('calls',process.argv[2]+'\\n');",
      "if(process.env.PATH || process.env.HOME)process.exit(2);",
      "if(process.argv[2]==='compact'){",
      "if(process.argv[3]!=='--protocol=json-v1'||JSON.parse(input).text!=="+JSON.stringify(raw)+")process.exit(3);",
      'console.log(JSON.stringify('+JSON.stringify(reply)+'));',
      "}else if(process.argv.slice(2).join(' ')==='restore --encoding text-lines-v1'&&input==='encoded')",
      'process.stdout.write('+JSON.stringify(opt.restored??raw)+');',
    ].join('\n'),{mode:0o700});
  };
  return {install,calls:join(dir,'calls'),config:join(dir,'classifier.json')};
}

test('Sift: missing binary, unsupported inputs, corrupt restoration and poor savings keep raw data',async t=>{
  const {install,calls} = setup(t);
  assert.equal(await siftPreview(command,raw),undefined);
  install();
  for(const cmd of ['cat file.txt','cat pods.json | head','git diff; echo ok','git diff --stat',undefined]) {
    assert.equal(await siftPreview(cmd,raw),undefined);
  }
  for(const value of ['short',raw+'\0','a'.repeat(131073)]) assert.equal(await siftPreview(command,value),undefined);
  assert.equal(await siftPreview(command,raw,AbortSignal.abort()),undefined);
  assert.equal(existsSync(calls),false);
  for(const opt of [{restored:raw.trim()},{encoding:'raw'},{output_tokens:0},{output_tokens:745},
    {input_tokens:3000,output_tokens:2401},{text:raw},{version:2}]) {
    install(opt);
    assert.equal(await siftPreview(command,raw),undefined);
  }
  install({input_tokens:1280,output_tokens:1024});
  assert.deepEqual(await siftPreview('git diff --cached',raw),{output:'encoded',before:1280,after:1024});
});

test('Sift: separate shadow gate, only direct complete successes, recovery and no nested transforms',async t=>{
  const {install,calls,config} = setup(t);
  install();
  let handler,hook,session='first';
  const store=originalStore(),notes=[];
  t.after(()=>store.clear());
  filter({registerCommand:(_,cmd)=>{handler=cmd.handler;},on:(name,fn)=>{if(name==='tool_result')hook=fn;}},store);
  const ctx={sessionManager:{getSessionId:()=>session},ui:{notify:msg=>notes.push(msg)}};
  const run=args=>handler(args,ctx);
  const event={toolName:'bash',toolCallId:'id',isError:false,input:{command},content:[{type:'text',text:raw}],
    structuredContent:{output:raw,exit_code:0,truncated:false}};
  assert.equal(await hook(event,ctx),undefined);
  await run('sift on');
  assert.match(notes.at(-1),/shadow/);
  await run('sift shadow');
  assert.equal(existsSync(calls),false);
  assert.equal(await hook(event,ctx),undefined);
  assert.match(notes.at(-1),/1000 → 500/);
  session='other'; await run('sift on');
  assert.match(notes.at(-1),/shadow/);
  session='first'; await run('sift on');
  assert.equal(JSON.parse(readFileSync(config)).sift,'on');
  const result=await hook(event,ctx);
  assert.match(result.content[0].text,/^encoded\n\[Original:/);
  assert.equal(result.structuredContent,event.structuredContent);
  const id=result.content[0].text.match(/output show ([\w-]+)/)[1];
  assert.equal(store.get(id,session).text,raw);
  for(const change of [{isError:true},{structuredContent:{...event.structuredContent,truncated:true}},
    {parentToolCallId:'cm'}]) assert.equal(await hook({...event,...change},ctx),undefined);
  const script={toolName:'codemode',toolCallId:'cm',content:[{type:'text',text:'Script completed\n'},...event.content],
    details:{calls:[{id:'id',name:'bash',status:'ok'}]}};
  assert.equal(await hook(script,ctx),undefined);
  await run('off'); assert.equal(await hook(event,ctx),undefined);
  await run('local');await run('sift off');assert.equal(await hook(event,ctx),undefined);
  assert.equal(readFileSync(calls,'utf8'),'compact\nrestore\ncompact\nrestore\n');
});
