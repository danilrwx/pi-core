// Local planning signals only. Never infer permissions or start work from a label.
export const levels = ['trivial','easy','medium','hard','expert'] as const;
export type Kind = 'question' | 'research' | 'review' | 'fix' | 'feature' | 'verify';
export type Delegation = 'none' | 'single' | 'parallel';
export type Scenario = [string, Kind, typeof levels[number], Delegation];

const review = /\b(review|audit|assess|critique|read the proposed|audit the diff|inspect (the )?(diff|patch)|check (the )?(pr|mr|diff|patch))\b|ревью|в патче|в этом диффе|набор[а ]+изменений|разбери изменения|посмотри .{0,15}(?:измен[её]нн|рефакторинг)|аудит|оцени|проверь (?:изменения|патч|дифф|pr\b|mr\b)|посмотри (?:патч|дифф|pr\b|mr\b)/i;
const fix = /\b(fix|repair|correct|resolve|patch|debug and fix|stop|prevent|restore)\b|закрой утечку|исправ|почини|устрани|поправ|восстанови|избавь|убери (?:ошиб|баг|утеч|дубли)/i;
const verify = /\b(run|execute|exercise|rehearse|check|reproduce|validate|smoke[- ]test|benchmark|verify|test|rerun|re-run|measure)\b|запусти|прогони|выполни|перезапусти|проверь|воспроизведи|протестируй|замерь|убедись/i;
const feature = /\b(give (?:the|our)|work in parallel on|add|implement|introduce|create|build|enable|support|extend|replace|rename|update|change|refactor|move|remove|upgrade|migrate|make|write|extract|split|switch|expose|display|allow|show|include|wire|integrate|design|port)\b|собери|добав|реализ|создай|сделай|настрой|поддерж|расшир|замени|переимен|обнови|измени|перенеси|удали|выдели|переведи|переделай|вынеси|напиши|включи|внедри|спроектируй|подключи/i;
const research = /\b(reconstruct|which module|find|locate|trace|investigate|inspect|diagnose|identify|determine|pinpoint|explore|track|figure out|look up|our|repo|repository|codebase|where|why does the|which file)\b|посмотри|найди|выясни|проследи|исследуй|изучи|установи причин|разберись|определи|где |у нас|в проекте|в коде|в репозитор|по логам/i;
const conceptual = /^(?:what|why|how|when|can you explain|explain|describe|compare|give me|чем |что |в ч[её]м |как |когда |почему |объясни|расскажи|поясни|сравни)/i;
const readOnly = /\b(?:without (?:editing|modifying|changing)|do not (?:edit|fix|change)|read.only|no (?:edits|changes))\b|без (?:изменений|правок)|не (?:меняй|исправляй|правь|трогай)|ничего не/i;
const parallel = /\bin parallel\b|\bindependently\b|\b(?:independent|separate) (?:passes|verification|tasks|checks|reviews|teams|streams|workstreams|agents)\b|параллельно|независимо|независимы[ехм] (?:част|патч|задач|проверк|направлен)/i;
const critical = /\b(?:security|auth(?:entication|orization)?|oauth|permissions?|privilege|race conditions?|races?|deadlocks?|concurren(?:cy|t)|tenant isolation|interleaving|without losing|never loses|replicated ledger|corruption|data loss|migrations?|zero.downtime|encryption|cryptograph\w*|cross.tenant|idempotenc\w*|double charg\w*|atomicity)\b|безопасност|авторизац|аутентификац|миграци|гонк[аиу]|взаимоблокиров|потер[яию] данных|утечк[аиу] данных|без простоя|идемпотент|шифрован|конкурентн|прав доступа|атомарн|взаимная блокиров|изоляци.{0,8}арендатор|разграничение|утечку|без остановки|пропали правки|пропадают .{0,10}записи/i;
const complex = /\b(?:across|distributed|end.to.end|architecture|multi.service|intermittent|backward[s]? compatib\w*|redesign|rollout|multiple services|managed heap|both .+ and|simultaneous|partial initialization|conflict detection)\b|архитектур|распредел[её]н|сквозн|обратн\S* совместим|нескольк\S* (?:сервис|модул)|полный цикл|синхронизаци|регресси|периодическ|нестабильн/i;
const lookup = /\b(?:where|which (?:file|module|http status)|locate|look up|path|version|default value|what is|what does|does|git diff --check)\b|вывода версии|что возвращает|найди определение|^где |в каком файле|какая версия|путь к|что такое|как расшифров/i;
const routine = /\b(?:typo|rename|label|spelling|comment|readme|wording|tooltip|lint|unit tests?|formatting|color|bump|alias|copy button|default sort)\b|опечат|переимен|подпис[ьи]|комментар|подсказк|линтер|цвет|заголов|текст кнопк|уже существующ|пустого списка/i;

function kindFor(text: string): Kind {
  if (review.test(text) && !/^(?:fix|implement|add|исправ|добав)/i.test(text)) return 'review';
  if (/^(?:исправ|почини|fix |repair )|[.!]\s*(?:исправь|почини|fix |repair )/i.test(text)) return 'fix';
  if (/^(?:explain|walk me through|can you explain|объясни|поясни)/i.test(text) && !/in (?:our|this) (?:code|repo)|в нашем/i.test(text)) return 'question';
  if (conceptual.test(text)) return research.test(text) ? 'research' : 'question';
  if (readOnly.test(text) && research.test(text) && !verify.test(text)) return 'research';
  if (/^when |^in a .+ why |^does /i.test(text)) return 'question';
  // Prefer the first requested action, not incidental nouns like “test” in “add a test”.
  const actions: [Kind, RegExp][] = [['fix',fix], ['research',research], ['verify',verify], ['feature',feature]];
  let first = Infinity, kind: Kind = 'question';
  for (const [label,pattern] of actions) {
    const index = text.search(pattern);
    if (index >= 0 && index < first) { first = index; kind = label; }
  }
  return kind;
}

export function taskProfile(request: string) {
  const text = request.trim().slice(0,4000);
  const kind = kindFor(text);
  const split = parallel.test(text) && !/not in parallel|не параллельно|последовательно|sequentially/i.test(text);
  const level = !text ? 0 : critical.test(text) ? 4 : complex.test(text) || text.length > 150 ? 3 :
    lookup.test(text) && ['question','research','verify'].includes(kind) ? 0 :
    split && kind !== 'verify' ? 2 : routine.test(text) ? 1 :
    kind === 'verify' || kind === 'question' ? (text.length < 85 ? 1 : 2) : 2;
  const delegation: Delegation = split ? 'parallel' : kind === 'question' || level <= 1 ? 'none' : 'single';
  return {kind, level: levels[level], delegation, difficulty: level * 0.75};
}
