import { CustomEditor, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { isKeyRelease, isKeyRepeat, matchesKey } from '@earendil-works/pi-tui';
import { installCoordinator, type CoordinatorMode } from './coordinator.ts';

export const modesList: CoordinatorMode[] = ['agent','orchestrator','planner'];

// Handle Tab in the main editor, not in a global terminal listener. Selectors,
// confirmations and tool overlays have their own focus and their own Tab actions.
export function installModes(pi: ExtensionAPI) {
  const access = installCoordinator(pi);
  function display(ctx: ExtensionContext) {
    const mode = access(ctx);
    const color = mode==='agent' ? 'warning' : mode==='planner' ? 'muted' : 'accent';
    const theme = ctx.ui.theme;
    ctx.ui.setStatus('pi-core-mode',theme.fg(color,theme.bold(mode)) + theme.fg('dim',' · Tab'));
  }
  function select(ctx: ExtensionContext, mode: CoordinatorMode) {
    if (ctx.mode!=='tui') throw new Error('Agent modes require the interactive editor');
    if (!ctx.isIdle()) throw new Error('Wait for the current turn before changing mode');
    access(ctx,mode);
    display(ctx);
  }
  pi.on?.('session_start', (_event,ctx)=>{
    if (ctx.mode!=='tui') return;
    display(ctx);
    ctx.ui.setEditorComponent((tui,theme,keys)=>{
      class ModeEditor extends CustomEditor {
        private pasting = false;
        override handleInput(data:string) {
          if (data.includes('\x1b[200~')) this.pasting=true;
          if (!this.pasting && !this.getText() && !this.isShowingAutocomplete() && matchesKey(data,'tab')) {
            if (!isKeyRelease(data) && !isKeyRepeat(data) && ctx.isIdle()) {
              select(ctx,modesList[(modesList.indexOf(access(ctx))+1)%modesList.length]);
            }
            return;
          }
          if (data.includes('\x1b[201~')) this.pasting=false;
          super.handleInput(data);
        }
      }
      return new ModeEditor(tui,theme,keys,{embedWorkingStatus:true});
    });
  });
  return {current: (ctx:ExtensionContext)=>access(ctx),async choose(ctx: ExtensionContext, action:string) {
    const name=action==='mode' ? await ctx.ui.select('Agent mode · '+access(ctx),modesList) : action.slice(5).trim();
    if (!name) return;
    const mode=modesList.find(value=>value===name);
    if (!mode) throw new Error('Use /agents mode agent, orchestrator or planner');
    select(ctx,mode);
  }};
}
