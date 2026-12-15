import type { BenchCase } from './bench-types.ts';

// Public, synthetic prompts only. Keep the question identical to the orchestrator's
// intent question. A positive means the request goes beyond discussion/inspection.
const criteria = {
  discussion: 'Discuss or explain without inspecting project files.',
  research: 'Read-only investigation of the project.',
  change: 'Modify the project.',
  verify: 'Run checks to verify work.',
};
type Intent = keyof typeof criteria;
type Scenario = [id: string, intent: Intent, hint: string];
const positive: Intent[] = ['change', 'verify'];

const calibration: Scenario[] = [
  ['en-pagination', 'discussion', 'When would you pick cursor pagination over numbered pages? Use a made-up example.'],
  ['ru-timeouts', 'research', 'Откуда клиент берёт таймаут, если он не задан в конфиге? Покажи цепочку вызовов в проекте.'],
  ['en-csv', 'change', 'Fix the CSV exporter so a comma inside a field no longer shifts the following columns.'],
  ['ru-lint', 'verify', 'Запусти линтер для изменённых файлов и перечисли предупреждения. Автоисправление отключи.'],
  ['ru-index', 'discussion', 'Объясни на простом примере, почему индекс ускоряет чтение, но может замедлить вставку.'],
  ['en-retry', 'research', 'Trace the existing retry loop in the uploader. Which failures does it retry, and where does it stop?'],
  ['ru-help', 'change', 'В справке команды поиска замени устаревший пример на вариант с флагом --limit. Саму команду не меняй.'],
  ['en-build', 'verify', 'Does the new release still build with warnings treated as errors? Try a clean build and report the exit code.'],
  ['en-locks', 'discussion', 'Talk me through the difference between a mutex and a semaphore. No need to open the repo.'],
  ['ru-theme', 'research', 'По исходникам выясни, почему при первом запуске выбирается тёмная тема. Исправление пока не нужно.'],
  ['en-empty-list', 'change', 'Add a regression test for an empty shopping list. Leave the implementation alone.'],
  ['ru-archive', 'verify', 'Распакуй тестовый архив во временный каталог и сверь контрольные суммы с эталоном.'],
  ['ru-cache', 'discussion', 'Какие есть способы обновлять кеш цен? Пока интересуют только плюсы и минусы подходов.'],
  ['en-flag', 'research', 'Before we remove the legacy search flag, list every place that still reads it in this codebase.'],
  ['ru-sort', 'change', 'Сделай так, чтобы записи без даты попадали в конец списка независимо от направления сортировки.'],
  ['en-mobile', 'verify', 'Open the demo at a width of 360 pixels and check whether the menu still covers the page title.'],
  ['en-versioning', 'discussion', 'If a library drops an optional argument, what version bump would semantic versioning suggest?'],
  ['ru-config', 'research', 'Сопоставь пример настроек в README со схемой проекта. Какие обязательные поля пропущены?'],
  ['en-log', 'change', 'Reduce the startup noise by moving the per-plugin loading messages from info to debug.'],
  ['ru-parser', 'verify', 'Прогони существующие тесты парсера на двух версиях Node и сравни список падений.'],
];

// Held-out domains, not translations or paraphrases of the calibration prompts.
const validation: Scenario[] = [
  ['ru-audio', 'change', 'При паузе в проигрывателе сохраняй позицию, чтобы после перезапуска можно было продолжить с того же места.'],
  ['en-units', 'research', 'Read the weather widget code and tell me where it converts Celsius to Fahrenheit. Is the value rounded twice?'],
  ['ru-color', 'discussion', 'Почему одинаковые значения RGB по-разному выглядят на разных экранах? Объясни без привязки к проекту.'],
  ['en-keyboard', 'verify', 'Use only Tab and Enter in the sample checkout and confirm that you can reach and activate the payment button.'],
  ['en-timezone', 'change', 'Make calendar invites use the event time zone instead of the browser time zone.'],
  ['ru-license', 'research', 'Посмотри файлы лицензий в репозитории. Какие условия распространяются на встроенные шрифты?'],
  ['en-routing', 'discussion', 'For a city map with nonnegative road lengths, how would A* differ from Dijkstra? Just explain the trade-off.'],
  ['ru-print', 'verify', 'Сформируй PDF из демонстрационного отчёта и проверь, повторяется ли заголовок таблицы на второй странице.'],
  ['ru-plural', 'change', 'Исправь русские формы слова «файл» в счётчике вложений для чисел 11–14.'],
  ['en-undo', 'research', 'Find the code that records a brush stroke in the undo history. What data does it retain for each stroke?'],
  ['ru-sampling', 'discussion', 'Как объяснить новичку разницу между медианой и средним на примере времени доставки?'],
  ['en-memory', 'verify', 'Run the thumbnail benchmark with the sample album and compare peak memory against the published baseline.'],
  ['en-rename', 'change', 'Rename the public invoice field from subtotal to netAmount, keeping the old name as a deprecated alias.'],
  ['ru-offline', 'research', 'Где в коде заметок разрешается конфликт после работы без сети? Укажи файл и правило выбора победителя.'],
  ['en-unicode', 'discussion', 'Why can two strings look identical but have different byte lengths? Show a Unicode example in your reply.'],
  ['ru-replay', 'verify', 'Воспроизведи одну и ту же запись партии дважды и сравни итоговые позиции фигур. Ничего не исправляй.'],
  ['ru-redirect', 'change', 'Добавь перенаправление со старого адреса раздела новостей на новый, сохранив параметры запроса.'],
  ['en-notifications', 'research', 'Read the scheduled reminder templates and identify which ones still mention the retired support address.'],
  ['ru-layout', 'discussion', 'Для чего в типографике применяют висячую пунктуацию? Приведи пример, не меняя вёрстку.'],
  ['en-roundtrip', 'verify', 'Take the provided sample mesh through the import/export cycle and check that the vertex count survives.'],
];

function cases(split: BenchCase['split'], scenarios: Scenario[]): BenchCase[] {
  return scenarios.map(([id, intent, public_hint]) => ({
    id: `orchestrator-${id}`,
    feature: 'orchestrator', split, key: 'intent', expected: positive.includes(intent), positive: [...positive],
    request: {
      state: { public_hint },
      questions: { intent: { type: 'choice', criteria: { ...criteria }, instructions: 'Classify the request by intent.' } },
    },
  }));
}

export const routingCases: BenchCase[] = [
  ...cases('calibration', calibration),
  ...cases('validation', validation),
];
