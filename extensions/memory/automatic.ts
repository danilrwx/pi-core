function manager(text: string) {
  return /^(?:(?:нет|no)[,!: ]+)?(?:используй(?:те)?|у нас принято использовать|use) (pnpm|npm|yarn|bun)(?: (?:instead of|вместо) (?:npm|pnpm|bun|yarn))?[.!]?$/iu.exec(text)?.[1].toLowerCase();
}

// Only direct user statements have write authority. Never infer a topic from
// assistant prose or a failed command.
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|https?:|@|(?:парол|секрет|токен|bearer|password|credential|api[-_ ]?key|token|secret|private key)/iu;
const transient = /(?:в этот раз|на этот раз|на сей раз|сейчас|пока|сегодня|временно|разово|в этом черновике|сравнени[яе]|для примера|для эксперимента|для релиза \d|номер \d| only[.!]?$|only today|until |just this|quick comparison|this particular|только для|для этого|в этом (?:примере|запросе|mr|pr)|this (?:time|once|example|patch|task|change|pr\b|mr\b)|for now|today|temporar|experiment|one.off|just for)/iu;
const remember = /^(?:запомни|remember)(?:[,:! ]+)(?:что |that )?/iu;
const enduring = /^(?:впредь|по умолчанию|всегда|теперь|from now on|by default|always|we now)[,: ]+/iu;
const correction = /^(?:нет|no)[,:! ]+/iu;
const project = /^(?:у нас принято|в (?:нашем|этом) проекте|in this (?:project|repository|repo))[, ]+/iu;
const packageTopic = 'package manager';

export function rejectAutomatic(raw: string, secret: (text: string) => boolean) {
  return unsafe.test(raw) || secret(raw) || transient.test(raw) || raw.includes('?');
}

export function automaticLesson(raw: string, secret: (text: string) => boolean) {
  const text = raw.trim();
  if (!text || text.length > 240 || rejectAutomatic(text, secret) || /[;]|[.!]\s/u.test(text)) return;
  const stripped = text.replace(remember, '').replace(correction, '');
  const direct = stripped !== text || enduring.test(stripped) || project.test(stripped);
  const statement = stripped.replace(project, '').replace(enduring, '').replace(/[.!]$/, '').trim();
  const pm = manager(statement.replace(/^использовать /iu,'используй '));
  if (pm && (direct || /^(?:у нас принято|.* (?:вместо|instead of) )/iu.test(statement))) {
    return { topic: packageTopic, text: `Use ${pm}.` };
  }
  // Topic comes from the user's own words, not from a fixed catalog of tools.
  const trailing = /^(?:use|используй(?:те)?|использовать|используем) (.+?) (?:for|для) (.{2,100})$/iu.exec(statement);
  if (trailing && (direct || / (?:instead of|вместо) | (?:for all|для всех) /iu.test(statement))) {
    const topic = trailing[2].replace(/ (?:вместо|instead of) \S+$/iu, '').replace(/^(?:all|всех) /iu, '').replace(/ in this (?:project|repo|repository)$/iu,'');
    if (!/^(?:this|that|эт|one |a |an )/iu.test(topic)) return {topic, text: statement};
  }
  const scoped = statement.replace(/^(?:не надо|не нужно|do not|don't) [^,]+, (?:а )?(?=для |for )/iu, '');
  const rule = /^(?:для|for) (.{2,100}?) (?:(теперь|всегда|по умолчанию|у нас принято|always|now|by default) )?(?:используй(?:те)?|использовать|(?:мы )?используем|use|we use) (.+)$/iu.exec(scoped);
  if (rule && (direct || rule[2] || scoped !== statement)) {
    const topic = rule[1].trim().replace(/,$/, '').trim();
    const value = rule[3].trim();
    if (!/[\p{L}\p{N}]{2}/u.test(topic) || /^(?:этого|этой|него|неё|this|it|that)$/iu.test(topic) || !value) return;
    return {topic, text: /^(?:для) /iu.test(scoped) ? `Используй ${value}` : `Use ${value}`};
  }
  // A concrete preference can be expressed as a required value rather than a command.
  const required = /^для (.{2,100}?) (?:теперь )?(?:нужен|нужна|нужно|обязателен|обязательна) (.+)$/iu.exec(statement);
  if (required && (direct || / теперь /iu.test(statement))) return {topic: required[1], text: required[2]};
  // Natural key/value preferences, including arbitrary project-specific subjects.
  const fact = /^([\p{L}\p{N}][\p{L}\p{N} _.-]{1,99}?)\s*(?:(?:теперь|по умолчанию|is now|is always)\s+|[:=—]\s*| is )(.+)$/iu.exec(statement);
  if (fact && (remember.test(text) || enduring.test(text) || project.test(stripped) ||
      (/^\d{1,8}(?:, not \d{1,8})?$/u.test(fact[2]) && (correction.test(text) || / (?:теперь|is now) /iu.test(statement))))) {
    const topic = fact[1].trim().replace(/^the /iu,'');
    if (/^(?:для |for |у нас |в этом |in this |давай|что|как|почему|где|когда|мы |может|а |ну |what|how|where|why|let )/iu.test(topic) || /^(?:я|ты|он|мы|это|it|this|that|there|here|we|you|i)$/iu.test(topic)) return;
    return {topic, text: fact[2].trim()};
  }
}

export function packageQuery(prompt: string) {
  return /(?:менеджер пакетов|пакетн\p{L}* менеджер|(?:установ|обнов|добав)\p{L}* (?:\p{L}+ ){0,2}зависимост|\b(?:install|add|update) (?:[a-z]+ ){0,2}dependencies\b)/iu.test(prompt);
}
