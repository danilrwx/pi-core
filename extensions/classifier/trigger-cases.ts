export const triggers: {query:string;passages:string[];relevant:number[]}[] = [
  {
    query: 'Fix the React list losing focus when I reorder rows.',
    passages: [
      'When a React list loses focus after sorting',
      'When focus jumps between tabs on initial page load',
      'When a table sorts numeric values as strings',
      'When moving rows remounts the active input',
      'When a list scrolls slowly on mobile',
    ], relevant: [0, 3],
  },
  {
    query: 'Разберись, почему после смены часового пояса дата рождения сдвигается на день.',
    passages: [
      'При переводе времени встречи в местный часовой пояс',
      'При сортировке списка по дате рождения',
      'При сдвиге календарной даты из-за часового пояса',
      'При расчёте возраста в високосный год',
      'При смене языка календаря',
    ], relevant: [2],
  },
  {
    query: 'Make the CLI return a distinct exit code for an empty search result.',
    passages: [
      'When the CLI prints a blank line for an empty result',
      'When a search finds nothing but the CLI signals success',
      'When a subprocess exits before writing its output',
      'When the CLI rejects an empty search expression',
      'When scripting requires a separate status for no matches',
    ], relevant: [1, 4],
  },
  {
    query: 'Добавь поддержку перетаскивания вложений из почтового клиента.',
    passages: [
      'При изменении порядка вложений внутри письма',
      'При загрузке файлов через диалог выбора',
      'При отправке вложений из приложения по почте',
      'При вставке изображения из буфера обмена',
      'При скачивании всех вложений одним архивом',
    ], relevant: [],
  },
  {
    query: 'Find why Jest leaves a process running only after the database tests.',
    passages: [
      'When a database test fails to create its first connection',
      'When Jest skips tests selected by name',
      'When parallel tests overwrite shared database fixtures',
      'When Jest hangs after database tests finish',
      'When a test runner exits before assertions complete',
    ], relevant: [3],
  },
  {
    query: 'Исправь повторное списание баллов при двойном нажатии на кнопку заказа.',
    passages: [
      'При повторной обработке одного заказа после двойного клика',
      'При начислении баллов за несколько разных заказов',
      'При двойном списании баллов за одну покупку',
      'При возврате баллов за отменённый заказ',
      'При задержке обновления баланса на экране',
    ], relevant: [0, 2],
  },
  {
    query: 'Add syntax highlighting to fenced code in the Markdown preview.',
    passages: [
      'When inline code loses its monospace font',
      'When editing fenced code in the source pane',
      'When copying a code block from the preview',
      'When Markdown headings need anchor links',
      'When rendering language specific colors in fenced Markdown blocks',
    ], relevant: [4],
  },
  {
    query: 'Проверь, почему сборка Kotlin падает только при включённой минификации.',
    passages: [
      'При сбое запуска уже собранного приложения после минификации',
      'При ошибках сборки Kotlin на этапе уменьшения кода',
      'При медленной сборке Kotlin без оптимизаций',
      'При минификации стилей веб-приложения',
      'При росте размера отладочной сборки',
    ], relevant: [1],
  },
  {
    query: 'Teach the editor to preserve multiple cursors across undo.',
    passages: [
      'When undo restores text in the wrong document',
      'When typing with multiple cursors duplicates characters',
      'When redo clears the clipboard history',
      'When reopening a document restores the last cursor',
      'When multiple selections overlap during paste',
    ], relevant: [],
  },
  {
    query: 'Переведи отчёт о продажах на потоковую запись, чтобы не держать все строки в памяти.',
    passages: [
      'При потоковом чтении входного файла с заказами',
      'При пересчёте итоговых продаж по месяцам',
      'При сортировке небольшого отчёта в браузере',
      'При переполнении памяти во время формирования большого отчёта',
      'При переходе на построчную запись выгрузки продаж',
    ], relevant: [3, 4],
  },
  {
    query: 'The Python wheel builds but omits the bundled dictionaries. Fix packaging.',
    passages: [
      'When the source distribution is missing its build script',
      'When dictionary lookup returns the wrong spelling',
      'When a Python wheel lacks noncode resources',
      'When installing a wheel for an unsupported platform',
      'When packaged dictionary files disappear from built wheels',
    ], relevant: [2, 4],
  },
  {
    query: 'Добавь отображение отрицательных сумм в скобках только в печатной форме.',
    passages: [
      'При форматировании отрицательных чисел для печати',
      'При вводе отрицательной суммы с клавиатуры',
      'При разборе чисел в скобках из таблицы',
      'При округлении сумм перед расчётом налога',
      'При скрытии нулевых строк на печатной форме',
    ], relevant: [0],
  },
  {
    query: 'Diagnose the Rust borrow error when removing entries during map iteration.',
    passages: [
      'When two threads insert into a shared map',
      'When Rust rejects mutation of a map being iterated',
      'When an iterator returns entries in unstable order',
      'When deleting keys conflicts with a live iterator borrow',
      'When a map lookup borrows a temporary string',
    ], relevant: [1, 3],
  },
  {
    query: 'Сделай поиск по имени нечувствительным к разнице между е и ё.',
    passages: [
      'При поиске фамилий по первым буквам',
      'При смене регистра имён в профиле',
      'При исправлении опечаток в подсказках поиска',
      'При сортировке имён по русскому алфавиту',
      'При сопоставлении имён с разным написанием е и ё',
    ], relevant: [4],
  },
  {
    query: 'Add support for pen pressure to the eraser tool on drawing tablets.',
    passages: [
      'When pen tilt changes the brush angle',
      'When the eraser leaves pixels along a selection edge',
      'When palm touches interrupt tablet drawing',
      'When a pen button switches between brush and eraser',
      'When the eraser size changes with canvas zoom',
    ], relevant: [],
  },
  {
    query: 'Найди причину расхождения контрольных сумм при распаковке на Windows.',
    passages: [
      'При несовпадении сумм до начала скачивания архива',
      'При проверке размера архива после сжатия',
      'При различии хешей извлечённых файлов в Windows',
      'При ошибке открытия архива с длинным именем',
      'При изменении порядка файлов во время упаковки',
    ], relevant: [2],
  },
  {
    query: 'Stop the audio waveform from being redrawn while playback is paused.',
    passages: [
      'When a paused player keeps repainting its waveform',
      'When waveform peaks are clipped during recording',
      'When the playhead jumps after playback resumes',
      'When a paused player still decodes audio samples',
      'When waveform colors change with the theme',
    ], relevant: [0],
  },
  {
    query: 'Восстанови навигацию стрелками в выпадающем списке после фильтрации.',
    passages: [
      'При прокрутке списка мышью после фильтрации',
      'При потере навигации с клавиатуры в отфильтрованном списке',
      'При вводе текста в поле фильтра',
      'При сбое выбора стрелками после обновления вариантов',
      'При закрытии списка щелчком за его пределами',
    ], relevant: [1, 3],
  },
  {
    query: 'Make the game replay deterministic when the same random seed is used.',
    passages: [
      'When the seed is missing from saved preferences',
      'When a replay cannot load an older save format',
      'When identical seeds produce different replay outcomes',
      'When the random level generator produces too few obstacles',
      'When replay controls ignore playback speed changes',
    ], relevant: [2],
  },
  {
    query: 'Добавь распознавание аккордов по одновременно нажатым клавишам синтезатора.',
    passages: [
      'При воспроизведении аккордов по буквенным обозначениям',
      'При записи длительности нажатия клавиш синтезатора',
      'При распознавании мелодии по записи с микрофона',
      'При подсветке клавиш для выбранного аккорда',
      'При настройке чувствительности клавиш к силе удара',
    ], relevant: [],
  },
  {
    query: 'Fix the CSS grid overflowing only when a cell contains a long unbroken word.',
    passages: [
      'When a grid track expands to fit unbreakable text',
      'When empty grid cells collapse after filtering',
      'When long words overflow a fixed width tooltip',
      'When grid rows grow taller after text wraps',
      'When continuous text in a cell pushes the grid beyond its container',
    ], relevant: [0, 4],
  },
  {
    query: 'Почему автодополнение предлагает удалённые методы после переименования класса?',
    passages: [
      'При ошибке переименования класса в комментариях',
      'При исчезновении подсказок в новом классе',
      'При неверном порядке перегрузок в списке методов',
      'При устаревших подсказках методов после переименования класса',
      'При удалении дубликатов объявлений в исходном коде',
    ], relevant: [3],
  },
  {
    query: 'Add a dry run to the bulk photo renamer that lists proposed names.',
    passages: [
      'When undoing a completed batch rename',
      'When previewing batch file names without changing photos',
      'When imported photos have duplicate names',
      'When listing photos that failed to rename',
      'When renaming a single album in the library',
    ], relevant: [1],
  },
  {
    query: 'Устрани утечку памяти при многократном открытии и закрытии окна справки.',
    passages: [
      'При накоплении памяти после закрытия окон справки',
      'При медленной загрузке справки во время первого запуска',
      'При утечке ресурсов после повторных открытий справки',
      'При зависании окна справки во время поиска',
      'При увеличении размера справки после перевода',
    ], relevant: [0, 2],
  },
];
