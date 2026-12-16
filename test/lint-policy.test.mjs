import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const {default: lint} = await jiti.import('../extensions/golangci-lint/index.ts');
test('automatic lint checks only successful writes and forces fixes off', async t => {
  const cwd = mkdtempSync(join(tmpdir(),'pi-lint-'));
  const before = {...process.env};
  t.after(() => {
    process.env.PATH = before.PATH;
    if (before.PI_CODING_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before.PI_CODING_AGENT_DIR;
    rmSync(cwd,{recursive:true,force:true});
  });
  process.env.PI_CODING_AGENT_DIR = cwd;
  process.env.PATH = `${cwd}:${before.PATH}`;
  writeFileSync(join(cwd,'go.mod'),'module demo\n');
  writeFileSync(join(cwd,'.golangci.yml'),'');
  writeFileSync(join(cwd,'golangci-lint'),'#!/bin/sh\necho "$@" >> calls\n',{mode:0o700});
  const hooks = {}, ctx = {cwd,hasUI:false};
  const commands = {};
  lint({on:(name,fn)=>hooks[name]=fn,registerCommand:(name,cmd)=>commands[name]=cmd,sendMessage(){}});
  assert.deepEqual(Object.keys(commands),['lint']);
  assert.deepEqual(commands.lint.getArgumentCompletions('').map(i=>i.value), ['status','on','off']);
  assert.deepEqual(commands.lint.getArgumentCompletions('off ').map(i=>i.value), ['off project','off global']);
  await hooks.session_start({},ctx);
  await hooks.tool_result({toolName:'write',input:{path:'ok/a.go'}},ctx);
  await hooks.tool_result({toolName:'edit',input:{path:'bad/b.go'},isError:true},ctx);
  await hooks.agent_end({},ctx);
  assert.equal(readFileSync(join(cwd,'calls'),'utf8'),'--version\nrun --fix=false --timeout 5m ./ok\n');
});
