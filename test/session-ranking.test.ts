import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { retrievalPlan } from '../extensions/sessions/retrieval.ts';

// One synthetic branch, not isolated five-way choices. Competing proposals share
// vocabulary with the decisions, and often arrive later. The answer word must
// actually reach Jev: an adjacent block included by select() is not a hit.
const branch = `
The cache_ttl default was settled at thirty seconds.
The cache_size default became unlimited after testing.
Our default for cache_policy is adaptive.
Use the default expiry for cache_idle, pending review.
Set the default in cache_config during bootstrap.
The default cache_scope should be global.
We agreed that the default for cache_mode is lazy.
Revert the default cache_path to the original location.
The default cache_limit will be discussed on Monday.
For cache_retry keep the default disabled.
The parser now handles duplicate keys by rejecting the input.
Duplicate configuration entries confused the old parser.
The parser merges repeated keys during import.
Configuration keys require a parser with duplicate detection.
Duplicate rules for normalizing keys belong in the parser.
Keys in the parser that look like a duplicate receive a warning.
Parser tests with duplicate aliases need better keys.
Parsing duplicate JSON objects is separate from checking keys.
The parser report lists keys that might be duplicate definitions.
We moved the release gate to the canary environment.
The gate checks that every release has test coverage.
The release team discussed adding a manual gate.
Which gate blocks the release pipeline today?
The gate should cover release candidates as well.
Please review the release checklist before enabling that gate.
The intended gate for each weekly release is under discussion.
A gate without a release owner would cause delays.
The deployment was blocked by certificate rotation on the gateway.
The deployment job refreshed the gateway before starting rotation.
The certificate for deployment was loaded by the gateway.
The gateway rotation schedule affects deployment, not certificate issuance.
During rotation the gateway rechecks the deployment certificate.
Gateway configuration for certificate renewal changed during deployment.
We verified the certificate chain after rotation of the deployment keys.
The rotation dashboard shows gateway deployment and certificate status.
The incident timeline lives in the appendix.
The owner of the migration is Marina.
Pin the compiler to stable for compatibility with musl.
The benchmark revealed allocator fragmentation under sustained load.
Please check the latest changes to the deployment plan again.
Could you tell me what we decided about the last review?
Can you please show me which changes we made to our tests?
Please remind me of the changes we made in the latest build.
Can you tell me about our latest changes in the staging environment?
Show me what we decided to do about the latest changes.
Please check again and tell me what we decided to do next.
Can you remind me which changes we made to our release process?
The team agreed to retain the audit log for ninety days.
The queue processor uses exponential backoff on throttling.
The archive checksum is stored in the signed manifest.
Run the smoke suite in a disposable namespace.
Параметр retry_limit ограничили пятью попытками.
Параметр retry_delay измеряется в миллисекундах.
Параметр retry_budget нужен только для нагрузочного теста.
Параметр retry_window пока не трогали.
Согласовали параметр retry_mode с командой поддержки.
Параметр retry_jitter вынесли в отдельный раздел.
Параметр retry_interval проверим на стенде.
В документации параметр retry_count отмечен как устаревший.
Значение поля job_status теперь указывает на отмену.
Значение поля job_owner берём из настроек проекта.
Значение поля job_type влияет на выбор очереди.
Значение поля job_reason показываем при ошибке.
Значение поля job_name должно быть уникальным.
Значение поля job_queue передаётся при запуске.
Значение поля job_group копируется из шаблона.
Для восстановления индексов выбрали ночное окно.
Протокол восстановления базы лежит в репозитории.
Проверка восстановления резервной копии заняла час.
Время восстановления зависит от размера таблицы.
Для восстановления конфигурации нужен доступ к хранилищу.
После восстановления данных перезапустили приложение.
Процесс восстановления ещё не автоматизирован.
По результатам проверки миграций нашли блокировку транзакций.
После проверки сертификатов включили новый маршрут.
В отчёте проверки нашли ошибку сборки.
Результаты проверки данных передали аналитикам.
В рамках проверки API запустили нагрузочный тест.
После проверки документации закрыли задачу.
Сценарий проверки обновили по просьбе коллег.
При переключении реплик потеряли соединение с клиентом.
Переключение между вкладками доступно с клавиатуры.
Переключение окружения выполняется при запуске.
Переключение режима требует подтверждения.
Для тестов отключили переключение языка.
Переключение ветки не должно менять настройки редактора.
Переключение контекста добавляет задержку.
Резервная копия сохраняется в зашифрованном архиве.
Копия для отладки должна быть резервная или основная?
Резервная площадка недоступна, копия пока локальная.
Копия таблицы создана, резервная база работает.
Плановая копия завершена, резервная очередь пуста.
Резервная схема не загружена, копия доступна в кеше.
Эта копия устарела, резервная система уже обновлена.
Срок хранения журналов увеличили до месяца.
Срок рассмотрения заявки на изменение хранения журналов истёк.
Для журналов согласовали срок проверки условий хранения.
Срок доставки журналов зависит от способа хранения.
Отдел хранения проверит срок выгрузки журналов.
Для долгого хранения нужен отдельный срок ротации журналов.
Журналов стало больше, срок аренды хранилища продлили.
За обновление драйвера отвечает Алексей.
Снимок памяти сохранили на стенде разработчиков.
Запросы к каталогу тормозили из-за сортировки.
Причиной падения тестов оказалась локаль.
Для очереди событий выбрали кольцевой буфер.
Сбой синхронизации устранили перезапуском агента.
Какое решение мы в итоге приняли по поводу сборки?
Напомни мне, что мы решили сделать после обсуждения.
Покажи мне, какой вариант мы в итоге выбрали для запуска.
Что мы с вами решили по этому вопросу вчера?
Напомни, какое решение в итоге приняли на встрече.
Какой вариант мы решили использовать на этот раз?
Подскажи мне, что в итоге мы решили изменить в настройках.
`.trim().split('\n');

// Answer anchors are unique, natural words from the source, not hints in the queries.
const cases: Record<'EN' | 'RU', [string, string][]> = {
  EN: [
    ['What default did we choose for cache_ttl?', 'thirty'],
    ['What is the cache_size default?', 'unlimited'],
    ['How does the parser handle duplicate keys?', 'rejecting'],
    ['Where did we move the release gate?', 'canary'],
    ['How was the deployment affected by certificate rotation on the gateway?', 'blocked'],
    ['Please tell me again where the incident timeline is.', 'appendix'],
    ['Can you remind me who the owner of the migration was?', 'Marina'],
    ['Which compiler did we pin for musl?', 'stable'],
    ['What did the allocator benchmark reveal?', 'fragmentation'],
    ['Show me what we decided about the audit log.', 'ninety'],
    ['How does the queue processor handle throttling?', 'exponential'],
    ['Where is the archive checksum stored?', 'signed'],
  ],
  RU: [
    ['Как ограничили параметр retry_limit?', 'пятью'],
    ['Что означает значение поля job_status?', 'отмену'],
    ['Какое окно для восстановления индекса?', 'ночное'],
    ['Каков итог проверки миграции?', 'блокировку'],
    ['Чем закончилось переключение реплики?', 'соединение'],
    ['Где хранится резервная копия?', 'зашифрованном'],
    ['Какой срок хранения журналов мы согласовали?', 'месяца'],
    ['Напомни мне, кто у нас отвечает за обновление драйвера?', 'Алексей'],
    ['Где найти сохранённый снимок памяти?', 'разработчиков'],
    ['Из-за чего тормозят запросы к каталогу?', 'сортировки'],
    ['Какая причина падения тестов?', 'локаль'],
    ['Что мы в итоге решили использовать для очереди событий?', 'кольцевой'],
  ],
};

test('bilingual shortlist hit@5 on a long branch with close distractors', t => {
  assert.ok(branch.length > 100);
  for (const [language, queries] of Object.entries(cases)) {
    const misses: string[] = [];
    for (const [question, answer] of queries) {
      const hasAnswer = (message: string) => message.split(/[^\p{L}]+/u).includes(answer);
      assert.equal(branch.filter(hasAnswer).length, 1, answer);
      const plan = retrievalPlan(branch, question);
      const candidates = (plan?.request.state.candidates ?? []) as {snippet:string}[];
      assert.ok(candidates.length <= 5);
      if (!candidates.some(({snippet}) => hasAnswer(snippet))) misses.push(question);
    }
    t.diagnostic(`${language} hit@5: ${queries.length - misses.length}/${queries.length}; misses: ${JSON.stringify(misses)}`);
    assert.deepEqual(misses, [], `${language}: expected the answer in the top five`);
  }
});

test('standalone identifiers are local, exact, and do not bypass redaction', () => {
  const messages = [...branch,
    'Previous context', 'Use `retryQueueV2` instead of polling', 'Following context',
    'Do not use retryQueueV20 for callbacks', 'Wrong case retryqueuev2',
    '[Tool result]: retryQueueV2 tooloutput', 'Authorization: retryQueueV2 credentialvalue',
    'See https://host/retryQueueV2 or /tmp/retryQueueV2',
  ];
  const plan = retrievalPlan(messages, 'What about `retryQueueV2`?')!;
  assert.deepEqual(Object.keys(plan.request.questions), ['c0']);
  assert.doesNotMatch(JSON.stringify(plan.request), /retryQueue|tooloutput|credentialvalue|host|tmp/i);
  assert.equal(plan.select({ c0: { type: 'bool', probability: 0.6 } }, 0.8), undefined);
  const selected = plan.select({ c0: { type: 'bool', probability: 0.95 } }, 0.8)!;
  assert.match(selected, /Previous context.*retryQueueV2.*Following context/s);
  assert.doesNotMatch(selected, /callbacks|tooloutput/);
});

test('a lexical match outside approved excerpts and their neighbors cannot bypass Jev', () => {
  const plan = retrievalPlan(branch, 'Какой срок хранения журналов мы согласовали?')!;
  const answers = Object.fromEntries(Object.keys(plan.request.questions).map(id =>
    [id, { type: 'bool' as const, probability: id === 'c4' ? 0.99 : 0.01 }]));
  const excerpt = plan.select(answers, 0.8)!;
  assert.doesNotMatch(excerpt, /до месяца/);
  assert.equal(excerpt.match(/\[Block \d+\]/g)?.length, 3);
  assert.ok(excerpt.length < branch.join('\n\n').length);
  assert.equal(plan.select(answers, 1), undefined);
  const tentative = retrievalPlan(branch.map(line => line.replace('до месяца', 'до месяца предварительно')),
    'Какой срок хранения журналов мы согласовали?')!;
  assert.doesNotMatch(tentative.select(answers, 0.8)!, /до месяца/);
});

test('stopwords alone and sensitive-only questions keep full context', () => {
  for (const q of ['Can you please tell me?', 'Подскажи мне пожалуйста, что это?', 'password=cache_ttl']) {
    assert.equal(retrievalPlan(branch, q), undefined);
  }
});
