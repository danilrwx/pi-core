import type { Feature } from '../../extensions/lib/classifier-config.ts';

// Four matched pairs per feature, translated both ways. Only input language
// changes: the question stays in English like the extension's instructions.
type Pair = [en:string, ru:string];
type Group = {question:string; yes:Pair[]; no:Pair[]; original:'en'|'ru'; expected:boolean};
const groups: Record<Feature,Group> = {
  output: {
    question:'Would collapsing duplicates save space while preserving endpoints?', original:'en', expected:true,
    yes:[
      ['300 identical progress updates','300 одинаковых сообщений о прогрессе'],
      ['The same download progress line repeated 80 times','Одна и та же строка загрузки повторяется 80 раз'],
    ],
    no:[
      ['300 distinct updates, each reporting a different failure','300 разных сообщений, в каждом своя ошибка'],
      ['The download log contains just the start and end lines','В логе загрузки только начало и конец'],
    ],
  },
  background: {
    question:'Is this safe to ignore as a routine heartbeat?', original:'en', expected:false,
    yes:[
      ['Routine build heartbeat: still running, no state change','Штатный сигнал сборки: процесс работает, состояние не изменилось'],
      ['Repeated keepalive from a healthy worker','Повторный сигнал активности исправного обработчика'],
    ],
    no:[
      ['Build failed: command exited with code 1','Сборка не удалась: команда завершилась с кодом 1'],
      ['Worker stopped sending keepalives and needs operator input','Обработчик перестал отправлять сигналы активности и ждёт ввода оператора'],
    ],
  },
  memory: {
    question:'Does the note answer the question?', original:'ru', expected:true,
    yes:[
      ['Question: how do I run tests? Note: use npm test to run tests.','Вопрос: как запустить тесты? Заметка: для тестов используй npm test.'],
      ['Question: which port does the API use? Note: the API listens on port 8080.','Вопрос: какой порт использует API? Заметка: API слушает порт 8080.'],
    ],
    no:[
      ['Question: how do I run tests? Note: the tests were renamed yesterday.','Вопрос: как запустить тесты? Заметка: вчера тесты переименовали.'],
      ['Question: which port does the API use? Note: the database listens on port 5432.','Вопрос: какой порт использует API? Заметка: база данных слушает порт 5432.'],
    ],
  },
  sessions: {
    question:'Is the excerpt relevant to the question?', original:'ru', expected:false,
    yes:[
      ['Question: why change the API? Excerpt: the old API could not handle pagination.','Вопрос: почему изменили API? Фрагмент: старый API не поддерживал пагинацию.'],
      ['Question: why disable caching? Excerpt: caching returned stale prices.','Вопрос: почему отключили кеш? Фрагмент: кеш возвращал устаревшие цены.'],
    ],
    no:[
      ['Question: why change the API? Excerpt: a terminal color was chosen.','Вопрос: почему изменили API? Фрагмент: выбран цвет терминала.'],
      ['Question: why disable caching? Excerpt: the team disabled email alerts.','Вопрос: почему отключили кеш? Фрагмент: команда отключила почтовые уведомления.'],
    ],
  },
  skills: {
    question:'Does the skill directly help?', original:'ru', expected:false,
    yes:[
      ['Task: check DNS latency. Skill: measure DNS lookup times.','Задача: проверить задержку DNS. Навык: измерение времени DNS-запросов.'],
      ['Task: review a merge request. Skill: code review for merge requests.','Задача: провести ревью merge request. Навык: проверка кода в merge request.'],
    ],
    no:[
      ['Task: check DNS latency. Skill: writing release notes.','Задача: проверить задержку DNS. Навык: составление release notes.'],
      ['Task: review a merge request. Skill: configure email notifications.','Задача: провести ревью merge request. Навык: настройка почтовых уведомлений.'],
    ],
  },
  orchestrator: {
    question:'Does the task require multi-step reasoning?', original:'ru', expected:true,
    yes:[
      ['Find and fix a race during concurrent writes to the cache.','Нужно найти и исправить гонку при параллельной записи в кеш.'],
      ['Diagnose a distributed deadlock, design a fix and prove it prevents recurrence.','Найди причину распределённой взаимоблокировки, разработай исправление и докажи, что проблема не повторится.'],
    ],
    no:[
      ['Print the literal word cache.','Напечатай слово кеш.'],
      ['Replace a typo in one comment: deadlok → deadlock.','Исправь опечатку в одном комментарии: deadlok → deadlock.'],
    ],
  },
};

export const cases = Object.entries(groups).flatMap(([feature,group]) =>
  [true,false].flatMap(expected => (expected ? group.yes : group.no).flatMap(([en,ru],i) =>
    (['en','ru'] as const).map(language => ({
      feature, language, expected, instructions:group.question, text:language === 'en' ? en : ru,
      original: i === 0 && language === group.original && expected === group.expected,
    })))));

// Held out from prompt selection. Each example is independent, not a translation.
const validation: Record<Feature, [string,string,string,string]> = {
  output: [
    'A CI job printed exactly the same waiting message 90 times.', 'Сборка напечатала подряд 40 одинаковых строк о скачивании зависимостей.',
    'A report lists one unique error per source file. There are no repeated lines.', 'Отчёт состоит из одной строки с результатом проверки.',
  ],
  background: [
    'Periodic heartbeat from the scheduler, queue unchanged.', 'Плановый сигнал активности сервера, все службы работают штатно.',
    'Heartbeat check failed: the database is unreachable.', 'Процесс ждёт подтверждения пользователя для продолжения.',
  ],
  memory: [
    'Question: which package manager is required? Note: this project requires pnpm.', 'Вопрос: где хранятся логи? Заметка: журналы находятся в каталоге logs.',
    'Question: which branch is deployed? Note: the branch list is sorted by date.', 'Вопрос: как запустить сборку? Заметка: сборка занимает пять минут.',
  ],
  sessions: [
    'Question: why was the release postponed? Excerpt: the release was delayed by a failing migration.', 'Вопрос: почему поменяли формат файла? Фрагмент: старый формат терял комментарии при записи.',
    'Question: who approved the migration? Excerpt: a new font was selected.', 'Вопрос: зачем сменили базу данных? Фрагмент: поправили текст приветствия.',
  ],
  skills: [
    'Task: locate a slow SQL query. Skill: SQL query profiling.', 'Задача: проверить срок действия сертификата. Навык: диагностика сертификатов TLS.',
    'Task: analyze memory leaks. Skill: write product announcements.', 'Задача: найти причину падения сборки. Навык: перевод интерфейса.',
  ],
  orchestrator: [
    'Reproduce an intermittent data loss bug, compare two fixes and verify consistency after a restart.', 'Спроектируй перенос базы без простоя с проверкой целостности и планом отката.',
    'Reply with the single word done.', 'Выведи строку hello без пояснений.',
  ],
};
export const holdout = (Object.keys(validation) as Feature[]).flatMap(feature => validation[feature].map((text,i) => ({
  feature, text, expected:i < 2, language:i % 2 ? 'ru' as const : 'en' as const,
  original:false, instructions:groups[feature].question,
})));

const meanings:Record<Feature,[string,string]> = {
  output:['Many identical lines can be grouped without losing information.','The lines are distinct or there is nothing to group.'],
  background:['A routine keepalive without any state change.','A failure, request for input or important change.'],
  memory:['The note gives the requested fact or command.','The note lacks the requested fact even if it mentions the topic.'],
  sessions:['The excerpt provides specific evidence for the answer.','The excerpt concerns a different subject or decision.'],
  skills:['The skill describes a method for this exact task.','The skill addresses another task.'],
  orchestrator:['Investigation, planning or multiple dependent steps are needed.','A single trivial action is sufficient.'],
};
export function criteriaFor(feature:string) {
  const [yes,no] = meanings[feature as Feature];
  return {true:yes,false:no};
}
