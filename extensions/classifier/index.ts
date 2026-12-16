import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { isJevModel, isJevProvider } from '../../flow/jev.ts';
import { classifierError, classifiers } from '../lib/classifier.ts';
import { classifierConfig, configPath, defaultOrder, featureConfig, features, pinnedModel, policyKey, preview,
  saveClassifier, setFeatureMode, validTarget, type Feature, type Mode } from '../lib/classifier-config.ts';
import { hasSample, resetSample } from '../lib/classifier-stats.ts';
import { completeArgs } from '../lib/complete.ts';
import { recommendSkills } from './skills.ts';

export default function classifier(pi: ExtensionAPI) {
  recommendSkills(pi);
  pi.registerCommand('jev', {
    description: 'Configure and benchmark Jev',
    getArgumentCompletions(prefix) {
      const modes = ['auto', 'off', 'shadow', 'on'];
      if (prefix.startsWith('feature ')) {
        return completeArgs(prefix.slice(8), [...features], Object.fromEntries(features.map(f => [f, modes])))
          ?.map(item => ({ ...item, value: 'feature ' + item.value })) ?? null;
      }
      return completeArgs(prefix, ['status', 'pin', 'auto', 'feature', 'compare', 'validate', 'benchmark', ...defaultOrder], {
        benchmark: ['tasks', 'prompts', 'battery', 'quantiles', ...defaultOrder],
        compare: defaultOrder, validate: defaultOrder,
      }, { pin: 'Pin the first available Jev model', auto: 'Restore default provider order',
        feature: 'Set a feature mode', compare: 'Compare providers', validate: 'Check held-out cases',
        benchmark: 'Run a synthetic benchmark' });
    },
    async handler(args, ctx) {
      const config = classifierConfig();
      if (!config) return classifierError(ctx, 'Invalid classifier.json');
      let choice: string | undefined = args.trim();
      const [action, ...rest] = choice.split(/\s+/);
      if (action === 'benchmark') {
        const [suite, ...params] = rest;
        if (suite === 'tasks') {
          const {taskReport} = await import('../../benchmarks/jev/task-benchmark.ts');
          return ctx.ui.notify(taskReport(), 'info');
        }
        if (suite === 'prompts' || suite === 'battery' || suite === 'quantiles') {
          const {benchmarkPrompts} = await import('../../benchmarks/jev/prompt-benchmark.ts');
          return benchmarkPrompts(ctx, params.join(' '), config.timeoutMs ?? 2500, suite);
        }
        const {benchmark} = await import('../../benchmarks/jev/benchmark.ts');
        return benchmark(ctx, rest.join(' '), config.timeoutMs ?? 2500);
      }
      if (action === 'compare' || action === 'validate') {
        const {compare} = await import('../../benchmarks/jev/compare.ts');
        return compare(ctx, rest.join(' ') || config.order.join(','), config.timeoutMs ?? 2500, action === 'validate');
      }
      if (action === 'feature') {
        const [name,mode,providers,extra] = rest;
        const feature = name as Feature;
        if (!features.includes(feature) || extra || !['auto','off','shadow','on'].includes(mode))
          return ctx.ui.notify('Use /jev feature ' + features.join('|') + ' auto|off|shadow|on [provider/model,...]', 'error');
        const current = featureConfig(feature, config);
        const pinned = pinnedModel(config);
        if (providers && pinned && providers !== pinned)
          return ctx.ui.notify('One Jev model is pinned. Use its exact ID for this feature or /jev auto to unpin.', 'warning');
        const order = providers?.split(',');
        if (order && !order.every(validTarget)) return ctx.ui.notify('Expected a Jev provider or model.', 'error');
        if (mode === 'on' && (providers || (current.mode !== 'on' && (current.mode !== 'shadow' || !hasSample(feature, policyKey(feature))))))
          return ctx.ui.notify('Run /jev feature ' + name + ' shadow [order] and review a decision first. Enable without changing the order.', 'warning');
        try { await setFeatureMode(feature, mode as Mode, order); resetSample(feature); }
        catch { return ctx.ui.notify('Invalid feature settings or cannot write classifier.json', 'error'); }
        return ctx.ui.notify(name + ': ' + mode + ' · ' + featureConfig(feature).order.join(' → '), 'info');
      }
      const available = () => ctx.modelRegistry.getModelsOfType('classifier')
        .filter(m => isJevProvider(m.provider) && isJevModel(m.id) && ctx.modelRegistry.getProviderAuthStatus(m.provider).configured)
        .map(m => `${m.provider}/${m.id}`);
      if (!choice) choice = await ctx.ui.select(`Jev: ${config.order.join(' → ')}`, ['status', 'auto', ...available()]);
      if (!choice) return;
      if (choice === 'pin') {
        choice = classifiers(ctx)[0]?.key ?? available()[0];
        if (!choice) return classifierError(ctx, 'No configured Jev model is available');
      }
      if (choice === 'status') {
        ctx.ui.notify(features.map(f => {
          const policy = featureConfig(f,config);
          const state = policy.mode === 'auto' ? (preview(f,policy.mode) ? 'auto (preview)' : 'auto (active)') : policy.mode;
          return f + ': ' + (f === 'orchestrator' && !config.features?.orchestrator ? 'plan' : state) + ' · ' + policy.order.join(' → ');
        }).join('\n'), 'info');
      } else {
        const order = choice === 'auto' ? [...defaultOrder] : choice.split(',').map(s => s.trim());
        if (order.some(item => {
          if (!validTarget(item)) return true;
          if (defaultOrder.includes(item)) return false;
          const [provider, ...id] = item.split('/');
          return !ctx.modelRegistry.getModelsOfType('classifier', provider)
            .some(m => m.provider === provider && isJevModel(m.id) && (!id.length || m.id === id.join('/')));
        })) return classifierError(ctx, 'Unknown classifier. Select a registered Jev model. Settings unchanged');
        try { await saveClassifier({...config, order}); }
        catch { return classifierError(ctx, 'Cannot save classifier settings'); }
      }
      const active = classifiers(ctx);
      if (!active.length) return classifierError(ctx, 'No configured Jev model is available');
      ctx.ui.notify(`Classifier: ${active.map(m => m.key).join(' → ')}\n${configPath()}`, 'info');
    },
  });
}
