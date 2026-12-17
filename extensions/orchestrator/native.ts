import {
  createCodemodeExtension, DefaultPackageManager, DefaultResourceLoader, getAgentDir,
  SettingsManager, type ExtensionContext,
} from '@earendil-works/pi-coding-agent';

// Resolve the parent's installed skill resources, not its prompt, executable extensions or MCP servers.
// A worktree may not have the parent project's installed packages. Never install a missing one.
async function skillPaths(cwd: string, parent: ExtensionContext, agentDir: string) {
  const source = parent.cwd || cwd;
  const settingsManager = SettingsManager.create(source, agentDir, {projectTrusted:true});
  const manager = new DefaultPackageManager({cwd:source, agentDir, settingsManager});
  const resources = await manager.resolve(async () => 'skip');
  return resources.skills.filter(skill => skill.enabled).map(skill => skill.path);
}

/** The caller reloads once, then supplies the exact tool list to createAgentSession. */
export async function nativeResources(cwd: string, role: string, settingsManager: SettingsManager, parent: ExtensionContext):
Promise<{resourceLoader: DefaultResourceLoader; tools: string[]}> {
  const writable = role === 'worker' || role === 'tester';
  if (!writable && role !== 'explorer' && role !== 'reviewer') throw new Error('Unsupported native child role');
  const trusted = parent.isProjectTrusted?.() === true && settingsManager.isProjectTrusted();
  if (writable && !trusted) throw new Error('Native execution requires a trusted project');
  const tools = ['read', 'grep', 'find', 'ls'];
  if (writable) tools.push('write', 'edit', 'bash', 'codemode');
  const agentDir = getAgentDir();
  const additionalSkillPaths = trusted ? await skillPaths(cwd, parent, agentDir) : [];
  // DefaultResourceLoader resolves packages even under noExtensions. Keep its discovery settings
  // separate from the child session settings and pass only already resolved skill paths.
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager: SettingsManager.inMemory({}, {projectTrusted:trusted}),
    noExtensions:true, noThemes:true, noPromptTemplates:true, noContextFiles:!trusted,
    noSkills:true, additionalSkillPaths,
    extensionFactories: writable ? [createCodemodeExtension({mode:'on', models:false})] : [],
    // Keep Pi's native tool descriptions. Ignore SYSTEM.md and APPEND_SYSTEM.md overrides.
    systemPromptOverride: () => undefined,
    appendSystemPrompt: [`Your role is ${role}. Stay within the assigned task. ${writable
      ? 'Use only authorized files and checks. Do not delegate. No publication or infrastructure access unless explicitly authorized by the parent grant.'
      : 'Inspect files only. Do not edit files, run commands or delegate.'}`],
  });
  return {resourceLoader, tools};
}
