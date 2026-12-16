import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { benchmark } from './benchmark.ts';
import { compare } from './compare.ts';
import { recommendSkills } from './skills.ts';
import { hasSample, resetSample } from '../lib/classifier-stats.ts';
import { preview, policyKey, pinnedModel, featureConfig, features, setFeatureMode, type Feature, localOptions, classifierConfig, configPath, defaultOrder, saveClassifier } from '../lib/classifier-config.ts';
import { classifiers, classifierError } from '../lib/classifier.ts';

import { ensureLocal } from '../lib/local-install.ts';
import { localModelPath, localPid, readyOnDisk, stopLocal } from '../lib/local-classifier.ts';

export default function classifier(pi: ExtensionAPI) {
  recommendSkills(pi);
  pi.on('session_shutdown', async () => { await stopLocal(); });
  pi.registerCommand('classifier', {
    description: 'Select a classifier or ordered fallback list: /classifier [status|jev|flash|auto|local|provider/model,...|feature NAME MODE [ORDER]|compare ORDER|validate ORDER|benchmark [all|properties|julia|quantiles [PROVIDER [FIRST]]|battery [PROVIDER [FIRST]]|prompts [PROVIDER [FIRST]]|tasks|context|skills|policy|mu [PROVIDER]|distill PROVIDER|direct [PROVIDER]|PROVIDER]]',
    async handler(args, ctx) {
      const config = classifierConfig();
      if (!config) return classifierError(ctx, 'Invalid classifier.json');
      let choice: string | undefined = args.trim();
      if (choice === 'benchmark properties') {
        const {benchmarkProperties} = await import('./property-benchmark.ts');
        return benchmarkProperties(ctx);
      }
      if (choice === "benchmark julia") {
        const {benchmarkJulia} = await import("./julia-search.ts");
        return benchmarkJulia(ctx);
      }
      const probe = /^benchmark\s+(prompts|battery|quantiles)(?:\s|$)/.exec(choice);
      if (probe) {
        const {benchmarkPrompts} = await import('./prompt-benchmark.ts');
        return benchmarkPrompts(ctx,choice.slice(probe[0].length).trim(),config.timeoutMs ?? 2500,probe[1] === 'quantiles' ? 'quantiles' : probe[1] === 'battery' ? 'battery' : 'prompts');
      }
      if (choice === 'benchmark tasks' || choice === 'benchmark all') {
        const {taskReport, operationsReport, benchmarkIntent} = await import('./task-benchmark.ts');
        ctx.ui.notify(taskReport(), 'info');
        await benchmarkIntent(ctx);
        if (choice === 'benchmark tasks' || ctx.signal?.aborted) return;
        ctx.ui.notify(operationsReport(), 'info');
      }
      if (choice === 'benchmark context' || choice === 'benchmark all') {
        const {benchmarkContext} = await import('./context-benchmark.ts');
        await benchmarkContext(ctx);
        if (choice === 'benchmark context' || ctx.signal?.aborted) return;
      }
      if (choice === 'benchmark skills' || choice === 'benchmark all') {
        const {benchmarkSkills} = await import("./skill-benchmark.ts");
        return benchmarkSkills(ctx,pi.getCommands().filter(c => c.source === "skill"));
      }
      if (/^benchmark\s+mu(?:\s|$)/.test(choice)) {
        const {compareMu} = await import("./mu.ts");
        return compareMu(ctx,choice.replace(/^benchmark\s+mu/, "").trim(),config.timeoutMs ?? 2500);
      }
      if (/^benchmark\s+distill(?:\s|$)/.test(choice)) {
        const {distill} = await import("./distill.ts");
        return distill(ctx,choice.replace(/^benchmark\s+distill/, "").trim(),config.timeoutMs ?? 2500);
      }
      if (/^benchmark(?:\s|$)/.test(choice)) return benchmark(ctx, choice.slice(9).trim(), config.timeoutMs ?? 2500);
      if (/^(compare|validate)(?:\s|$)/.test(choice)) {
        const [action,...rest] = choice.split(/\s+/);
        return compare(ctx, rest.join(' ') || 'local', config.timeoutMs ?? 2500, action === 'validate');
      }
      if (choice === 'feature' || choice.startsWith('feature ')) {
        const [,name,mode,providers,extra] = choice.split(/\s+/);
        const feature = name as Feature;
        if (!features.includes(feature) || extra || !['auto','off','shadow','on'].includes(mode)) {
          return ctx.ui.notify('Use /classifier feature ' + features.join('|') + ' auto|off|shadow|on [provider/model,...]', 'error');
        }
        const current = featureConfig(feature, config);
        const pinned = pinnedModel(config);
        if (pinned && !current.order.length && !providers && mode !== 'off')
          return ctx.ui.notify('Private data not authorized. To opt in: /classifier feature ' + name + ' shadow ' + pinned, 'warning');
        if (providers && pinned && providers !== pinned)
          return ctx.ui.notify('One model is pinned. Use its exact ID for this feature or /classifier auto to unpin.', 'warning');
        const order = providers?.split(',');
        if (mode === 'on' && (providers || (current.mode !== 'on' && (current.mode !== 'shadow' || !hasSample(feature, policyKey(feature)))))) {
          return ctx.ui.notify('Run /classifier feature ' + name + ' shadow [order] and review a decision first. Enable without changing the order.', 'warning');
        }
        if (mode !== 'off' && (order ?? current.order).length === 1 && (order ?? current.order).includes('local') && !readyOnDisk(localOptions(config.local))) {
          if (config.local?.model && config.local.model !== localOptions().model) return ctx.ui.notify('Missing configured local model', 'error');
          if (!await ensureLocal(ctx)) return;
        }
        try { await setFeatureMode(feature, mode as 'auto'|'off'|'shadow'|'on', order); resetSample(feature); }
        catch { return ctx.ui.notify('Invalid feature settings or cannot write classifier.json', 'error'); }
        return ctx.ui.notify(name + ': ' + mode + ' · ' + featureConfig(feature).order.join(' → '), 'info');
      }
      if (!choice) {
        const options = ctx.modelRegistry.getModelsOfType('classifier')
          .filter(m => ctx.modelRegistry.getProviderAuthStatus(m.provider).configured)
          .map(m => `${m.provider}/${m.id}`);
        choice = await ctx.ui.select(`Classifier: ${config.order.join(' → ')}`, ['status', 'jev', 'flash', 'auto', 'local', ...options]);
      }
      if (!choice) return;
      if (choice === 'jev' || choice === 'flash') {
        const family = choice === 'jev' ? /(?:^|\/)~?jev(?:-|$)/i : /(?:^|\/)~?julia-2-flash(?:$|[-.:])/i;
        const available = ctx.modelRegistry.getModelsOfType('classifier').filter(m => family.test(m.id) && m.provider !== 'local');
        const preferred = config.order.map(item => item.split('/')[0]);
        const rank = (model: typeof available[number]) => {
          if (pinnedModel(config) === model.provider + '/' + model.id) return -1;
          const i = preferred.indexOf(model.provider);
          return i < 0 ? preferred.length : i;
        };
        const candidates = available.sort((a,b) => rank(a) - rank(b));
        const target = candidates.find(m => classifiers(ctx, undefined, `${m.provider}/${m.id}`).length > 0);
        if (!target) return ctx.ui.notify(`No available ${choice === 'jev' ? 'Jev' : 'Julia-2 Flash'} classifier registered in Pi. Settings unchanged.`, 'error');
        choice = `${target.provider}/${target.id}`;
      }
      if (choice !== 'status') {
        const order = choice === 'auto' ? [...defaultOrder] : choice.split(',').map(s => s.trim());
        if (order.some(item => {
          const [provider, ...id] = item.split('/');
          if (!id.length && [...defaultOrder,'llama.cpp'].includes(provider)) return false;
          return !ctx.modelRegistry.getModelsOfType('classifier', provider === 'local' ? 'llama.cpp' : provider)
            .some(model => id.length ? model.id === id.join('/') : /(?:^|\/)jev(?:-|$)/.test(model.id));
        })) return classifierError(ctx, 'Unknown classifier. Settings unchanged');
        if (choice !== 'auto' && order.includes('local')) {
          const options = localOptions(config.local);
          if (options.model === localOptions().model && !await ensureLocal(ctx)) return;
          if (!readyOnDisk(options)) return ctx.ui.notify('Missing local runtime or model: ' + localModelPath(options), 'error');
        }
        try {
          await saveClassifier({...config, order});
          config.order = order;
        } catch { return classifierError(ctx, 'Cannot save classifier settings'); }
        if (!order.includes('local')) await stopLocal();
      }
      if (choice === 'status') ctx.ui.notify(features.map(f => {
        const policy = featureConfig(f,config);
        const state = policy.mode === 'auto' ? (preview(f,policy.mode) ? 'auto (preview)' : 'auto (active)') : policy.mode;
        if (!policy.order.length) return f + ': off · private data not authorized';
        const route = policy.order[0] === 'local' && (f === 'background' || f === 'output')
          ? 'rules/local' + (f === 'output' ? ' (bash); LSP: ' + policy.order.join(' → ') : '') : policy.order.join(' → ');
        return f + ': ' + (f === 'orchestrator' && !config.features?.orchestrator ? 'plan' : state) + ' · ' + route;
      }).join('\n'), 'info');
      const active = classifiers(ctx);
      if (choice !== 'status' && pinnedModel(config)) {
        const blocked = features.filter(f => !featureConfig(f,config).order.length);
        if (blocked.length) ctx.ui.notify('No private data permission: '+blocked.join(', ')+'. Classification skipped; no fallback.', 'warning');
      }
      if (!active.length) return classifierError(ctx, 'No configured classifier is available');
      const options = localOptions(config.local);
      const detail = active.some(m => m.local) ? `\nLocal: ${localPid() ? 'running' : 'on demand'}, ${options.threads} threads, ${options.context} tokens, idle ${options.idleTimeout}s` : '';
      ctx.ui.notify(`Classifier: ${active.map(m => m.key).join(' → ')}${detail}\n${configPath()}`, 'info');
    },
  });
}
