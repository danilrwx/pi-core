import assert from 'node:assert/strict';
import test from 'node:test';
import { installModes } from '../extensions/orchestrator/modes.ts';

test('Tab cycles idle editor modes without stealing tabs from drafts, paste or completion', async () => {
  const handlers = new Map<string,Function[]>();
  const tools = ['read','bash','edit','write','delegate','orchestrate','codemode'];
  let active=tools.slice(), editor:any, idle=true, label='';
  const pi:any = {
    on(name:string,fn:Function) { handlers.set(name,[...(handlers.get(name)??[]),fn]); },
    getAllTools:()=>tools.map(name=>({name})),getActiveTools:()=>active,setActiveTools:(names:string[])=>{active=names;},
  };
  const controller=installModes(pi);
  const ctx:any={mode:'tui',isIdle:()=>idle,sessionManager:{getSessionId:()=>'current'},ui:{
    theme:{fg:(_:string,s:string)=>s,bold:(s:string)=>s},setStatus:(_:string,s:string)=>{label=s;},
    setEditorComponent(factory:Function) {
      editor=factory({requestRender(){},terminal:{rows:30}}, {borderColor:(s:string)=>s}, {matches:()=>false});
    },
  }};
  for (const fn of handlers.get('session_start')!) fn({},ctx);
  assert.equal(label,'orchestrator · Tab');
  assert.deepEqual(active,['read','delegate','orchestrate']);
  const tab=()=>editor.handleInput('\t');
  idle=false; tab();
  assert.equal(controller.current(ctx),'orchestrator');
  await assert.rejects(controller.choose(ctx,'mode agent'),/current turn/);
  idle=true; tab();
  assert.equal(label,'planner · Tab');
  assert.deepEqual(active,['read']);
  let forwarded=0;
  editor.onExtensionShortcut=()=>{forwarded++;return true;};
  editor.setText('/ag'); tab(); editor.setText('');
  editor.isShowingAutocomplete=()=>true;tab();
  editor.isShowingAutocomplete=()=>false;
  editor.handleInput('\x1b[200~');tab();editor.handleInput('\x1b[201~');
  assert.equal(forwarded,5);
  assert.equal(controller.current(ctx),'planner');
  tab();assert.deepEqual(active,['read','bash','edit','write','codemode']);assert.equal(label,'agent · Tab');
  tab();assert.equal(controller.current(ctx),'orchestrator');
  assert.deepEqual(active,['read','delegate','orchestrate']);
  await controller.choose(ctx,'mode planner');
  assert.deepEqual(active,['read']);
});
