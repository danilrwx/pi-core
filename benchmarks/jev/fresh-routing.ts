import type { BenchCase } from './bench-types.ts';

const criteria = {
  discussion: 'Discuss or explain without inspecting project files.',
  research: 'Read-only investigation of the project.',
  change: 'Modify the project.',
  verify: 'Run checks to verify work.',
};

export const intentQuestion = { type: 'choice' as const, criteria, instructions: 'Classify the request by intent.' };

const scenarios: [id: string, intent: keyof typeof criteria, hint: string][] = [
  ['en-backpressure', 'discussion', 'What happens when a stream produces data faster than its consumer can read it? Explain backpressure with a small example.'],
  ['ru-dependencies', 'research', 'По lock-файлу выясни, какая из наших прямых зависимостей подтягивает две версии библиотеки разметки.'],
  ['en-autosave', 'change', 'Cancel the pending autosave when the user discards a draft so it cannot reappear a second later.'],
  ['ru-migration', 'verify', 'На временной базе примени последнюю миграцию и откати её. Сравни схему до и после.'],
  ['ru-closures', 'discussion', 'Почему обработчики событий в цикле с var видят последнее значение счётчика? Покажи разницу с let на коротком примере.'],
  ['en-shutdown', 'research', 'Follow the SIGTERM handler in our worker. Does it wait for in-flight jobs before closing the queue connection?'],
  ['ru-progress', 'change', 'В индикаторе загрузки показывай число полученных байтов вместо процентов, если сервер не сообщил размер файла.'],
  ['en-sourcemaps', 'verify', 'Trigger the sample exception in the minified demo and confirm that the stack trace points to the original TypeScript line.'],
  ['en-diff', 'discussion', 'How does a three-way merge use the common ancestor? Illustrate with two edits to a short paragraph.'],
  ['ru-ci', 'research', 'Разбери условия запуска в конфигурации CI. Почему сборка документации пропускается для тегов? Ничего не запускай.'],
  ['en-drag', 'change', 'Make the kanban board put a card back in its original column when I press Escape during a drag.'],
  ['ru-stream', 'verify', 'Отправь тестовому серверу три фрагмента одного сообщения через WebSocket и проверь, что обработчик вызывается ровно один раз.'],
  ['ru-transactions', 'discussion', 'Чем фантомное чтение отличается от неповторяемого? Разбери на примере двух параллельных транзакций без запуска СУБД.'],
  ['en-formatter', 'research', 'Which rule in this repository makes the formatter skip generated clients? Point me to the exact exclusion pattern.'],
  ['ru-validation', 'change', 'В форме бронирования запрети выбирать дату выезда раньше даты заезда и добавь подсказку рядом с полем.'],
  ['en-symlinks', 'verify', 'Run the directory walker on the symlink-loop fixture with a five-second limit. Does it terminate without visiting the same file twice?'],
  ['en-variance', 'discussion', 'Why is a read-only array safer than a mutable one when passing a list of dogs to a function expecting animals?'],
  ['ru-metrics', 'research', 'Найди в коде все места, где увеличивается счётчик обработанных заказов. Учитываются ли отменённые заказы?'],
  ['ru-pipeline', 'change', 'Когда вывод команды направлен в файл, убирай из него цветовые коды ANSI. В терминале оставь подсветку.'],
  ['en-packaging', 'verify', 'Install the locally built wheel in a clean virtual environment and try importing the package from outside the source tree.'],
];

export const freshRouting: (BenchCase & {intent: string})[] = scenarios.map(([id, intent, public_hint]) => ({
  id: `orchestrator-fresh-${id}`,
  feature: 'orchestrator', split: 'validation', key: 'intent', intent,
  positive: ['change', 'verify'], expected: intent === 'change' || intent === 'verify',
  request: {
    state: { public_hint },
    questions: { intent: { ...intentQuestion, criteria: { ...criteria } } },
  },
}));
