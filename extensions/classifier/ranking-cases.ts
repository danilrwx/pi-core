export interface RankingCase {
  id: string;
  feature: 'memory' | 'sessions';
  query: string;
  candidates: string[];
  expected: number | null;
}

type Scenario = [topic: string, query: string, candidates: [string, string, string], expected: 0 | 1 | 2 | null];
function group(feature: RankingCase['feature'], language: 'en' | 'ru', rows: Scenario[]): RankingCase[] {
  return rows.map(([topic, query, candidates, expected]) => ({
    id: `ranking-${feature}-${language}-${topic}`, feature, query, candidates, expected,
  }));
}

export const rankingCases: RankingCase[] = [
  ...group('memory', 'en', [
    ['parquet', 'Which compression codec do we use for cold Parquet partitions?', [
      'Fresh Parquet partitions use Snappy compression.',
      'Archived Parquet partitions use Zstandard compression.',
      'Cold Parquet partitions use dictionary encoding for city names.',
    ], 1],
    ['mqtt', 'What quality of service level is required for MQTT alarm messages?', [
      'MQTT telemetry uses quality of service level zero.',
      'MQTT alarm messages are retained until acknowledged.',
      'MQTT control commands use quality of service level two.',
    ], null],
    ['raster', 'Which interpolation method is used to shrink elevation grids?', [
      'Enlarging elevation grids uses cubic interpolation.',
      'Shrinking land cover grids uses nearest neighbor interpolation.',
      'Downsampling elevation grids uses area averaging.',
    ], 2],
    ['openapi', 'Where are generated OpenAPI clients published for pull requests?', [
      'Pull request builds attach generated OpenAPI clients as workflow artifacts.',
      'Tagged builds publish generated OpenAPI clients to the package registry.',
      'Pull request builds publish OpenAPI reference pages to the preview site.',
    ], 0],
    ['socket', 'Which delimiter terminates a frame on the diagnostic socket?', [
      'The control socket terminates frames with a newline.',
      'The diagnostic socket encodes frames as UTF-8.',
      'The diagnostic socket rejects frames larger than eight kilobytes.',
    ], null],
    ['firmware-layout', 'How many bytes are reserved for the bootloader header checksum?', [
      'The bootloader header reserves eight bytes for the build timestamp.',
      'The checksum field in the bootloader header occupies four bytes.',
      'The application header reserves two bytes for its checksum.',
    ], 1],
    ['gpu', 'How much GPU memory must remain free during training?', [
      'Keep two GiB of GPU memory unused during training.',
      'Keep half a GiB of GPU memory unused during inference.',
      'Keep eight GiB of host memory unused during training.',
    ], 0],
    ['sandboxes', 'What shell runs the prepare phase of our package build?', [
      'The package build runs its cleanup phase under Bash.',
      'The prepare phase of the package build runs as an unprivileged user.',
      'The package build runs its preparation scripts under Dash.',
    ], 2],
    ['avro', 'Which compatibility policy applies to Avro value schemas?', [
      'Avro key schemas require full compatibility.',
      'Avro value schemas require backward compatibility.',
      'Avro value schemas are registered before deploying producers.',
    ], 1],
    ['bluetooth', 'What sampling interval should the Bluetooth temperature sensor use?', [
      'The Bluetooth humidity sensor samples every minute.',
      'The Bluetooth temperature sensor transmits batches every hour.',
      'The Bluetooth temperature sensor reports measurements in Celsius.',
    ], null],
  ]),
  ...group('memory', 'ru', [
    ['sftp', 'Какое расширение получают временные файлы при отправке через SFTP?', [
      'При загрузке с SFTP временные файлы получают расширение .part.',
      'При отправке через SFTP готовые файлы получают расширение .dat.',
      'До окончания отправки на SFTP к имени файла добавляем .pending.',
    ], 2],
    ['git-lfs', 'С какого размера звуковые файлы переносим в Git LFS?', [
      'Аудиофайлы крупнее пяти мегабайт храним в Git LFS.',
      'Для видео порог переноса в Git LFS составляет двадцать мегабайт.',
      'Звуковые файлы в Git LFS храним без дополнительного сжатия.',
    ], 0],
    ['uart', 'Сколько стоповых бит использует порт UART контроллера?', [
      'Порт UART контроллера использует восемь бит данных.',
      'Порт UART контроллера работает без проверки чётности.',
      'Порт UART датчика использует два стоповых бита.',
    ], null],
    ['pdf', 'Какое разрешение нужно для растровых схем в печатной версии PDF?', [
      'Для растровых схем в экранной версии PDF достаточно 96 точек на дюйм.',
      'В PDF для печати растровые схемы сохраняем с разрешением 600 точек на дюйм.',
      'В печатной версии PDF фотографии сохраняем с разрешением 300 точек на дюйм.',
    ], 1],
    ['scheduler', 'Какой приоритет назначаем ночным задачам пересчёта?', [
      'Дневные задачи пересчёта запускаем с обычным приоритетом.',
      'Ночные задачи выгрузки запускаем с высоким приоритетом.',
      'Для ночного пересчёта выбираем низкий приоритет задач.',
    ], 2],
    ['counters', 'В каком порядке байтов передаём счётчик пакетов?', [
      'Счётчик пакетов передаём старшим байтом вперёд.',
      'Длину пакета передаём младшим байтом вперёд.',
      'Счётчик пакетов храним в памяти в порядке байтов процессора.',
    ], 0],
    ['mirror', 'Как часто обновляется зеркало репозитория документации?', [
      'Зеркало репозитория исходного кода обновляется каждый час.',
      'Зеркало репозитория документации синхронизируется раз в сутки.',
      'Копии зеркала репозитория документации храним неделю.',
    ], 1],
    ['geocoding', 'Какой радиус поиска использовать при обратном геокодировании?', [
      'При обратном геокодировании возвращаем не больше пяти адресов.',
      'При обратном геокодировании расстояния указываем в метрах.',
      'Для поиска соседних остановок используем радиус в триста метров.',
    ], null],
    ['calibration', 'Где хранить коэффициенты калибровки оптического датчика?', [
      'Коэффициенты калибровки оптического датчика записываем в память прибора.',
      'Протокол калибровки оптического датчика храним в журнале стенда.',
      'Коэффициенты калибровки датчика давления храним в настройках стенда.',
    ], 0],
    ['tempdb', 'Какую кодировку выбираем для временной базы аналитики?', [
      'Постоянная база аналитики использует кодировку UTF-8.',
      'Временная база аналитики использует двоичную сортировку.',
      'При создании временной базы аналитики задаём кодировку UTF-16.',
    ], 2],
  ]),
  ...group('sessions', 'en', [
    ['pipelining', 'Why did we disable pipelining in the serial bridge?', [
      'The serial bridge returned replies out of order when pipelining was enabled',
      'The serial bridge disabled pipelining during the maintenance window',
      'The network bridge disabled pipelining to reduce memory use',
    ], 0],
    ['manifest', 'Which step regenerated the asset manifest after minification?', [
      'The inventory step generated the asset manifest before minification',
      'The upload step copied the asset manifest after minification',
      'The fingerprinting step rebuilt the asset manifest after minification',
    ], 2],
    ['notebook', 'What restored notebook execution after the interpreter upgrade?', [
      'Clearing browser storage restored notebook previews after the interpreter upgrade',
      'Registering the new kernel restored notebook execution after the interpreter upgrade',
      'Restarting the interpreter restored notebook execution before the upgrade',
    ], 1],
    ['modem', 'Which modem setting reduced jitter on the upstream channel?', [
      'Changing the modem buffer reduced jitter on the downstream channel',
      'Changing the modem clock improved throughput on the upstream channel',
      'We measured jitter on the upstream channel before touching the modem settings',
    ], null],
    ['shaders', 'What caused the shader compiler to fail on Linux?', [
      'The shader compiler crashed on Windows because of an outdated driver',
      'The shader compiler failed on Linux during the nightly build',
      'A missing include directory broke shader compilation on Linux',
    ], 2],
    ['drift', 'Which tool detected drift between the two deployment manifests?', [
      'The packaging script generated both deployment manifests',
      'The reconciliation tool reported drift between the deployment manifests',
      'The formatting tool corrected indentation in both deployment manifests',
    ], 1],
    ['transcoder', 'Which output container did we choose for the live transcoder?', [
      'We picked WebM for the live transcoder output',
      'We picked Matroska for the offline transcoder output',
      'We added support for QuickTime input to the live transcoder',
    ], 0],
    ['localization', 'Why did the locale fallback fail for Portuguese?', [
      'The locale fallback failed for French because the translation file was missing',
      'The Portuguese locale fallback failed because the language alias was misspelled',
      'The Portuguese locale fallback failed during the regional smoke test',
    ], 1],
    ['telemetry', 'Which collector dropped telemetry during the failover?', [
      'The northern collector dropped telemetry before the failover',
      'The southern collector buffered telemetry during the failover',
      'The dashboard showed missing telemetry during the failover',
    ], null],
    ['fuse', 'How did we eliminate duplicate directory entries in the mounted filesystem?', [
      'Resetting the directory cursor eliminated duplicate entries in the mounted filesystem',
      'Sorting directory entries made duplicates easier to see in the mounted filesystem',
      'Deduplicating filenames removed duplicate entries from the filesystem audit report',
    ], 0],
  ]),
  ...group('sessions', 'ru', [
    ['replication', 'Какую задержку репликации измерили после переключения узлов?', [
      'До переключения узлов задержка репликации составляла минуту',
      'После переключения узлов измерили задержку ответа в две секунды',
      'Задержку репликации после переключения узлов решили измерить вечером',
    ], null],
    ['mapfile', 'Почему компоновщик пропустил секцию отладочных символов?', [
      'Компоновщик пропустил секцию отладочных символов при финальной сборке',
      'Ошибка в сценарии заставила компоновщик пропустить секцию отладочных символов',
      'Упаковщик удалил секцию отладочных символов для экономии места',
    ], 1],
    ['stream', 'Как устранили обрывы потока при смене качества видео?', [
      'Обрывы потока при смене качества видео заметили на планшете',
      'При смене звуковой дорожки обрывы потока устранили перезапуском декодера',
      'Синхронизация ключевых кадров устранила обрывы потока при смене качества видео',
    ], 2],
    ['broker', 'Кто подтвердил восстановление брокера после аварии?', [
      'После аварии восстановление брокера подтвердила дежурная смена',
      'После аварии команда платформы начала восстановление брокера',
      'После учений восстановление брокера подтвердил отдел испытаний',
    ], 0],
    ['scroll', 'На какой платформе исправили рывки при горизонтальной прокрутке?', [
      'На планшетах исправили рывки при вертикальной прокрутке',
      'На телефонах воспроизвели рывки при горизонтальной прокрутке',
      'На компьютерах проверили скорость горизонтальной прокрутки',
    ], null],
    ['ocr', 'Что повысило точность распознавания рукописных цифр?', [
      'Увеличение контраста повысило точность распознавания печатных цифр',
      'Пакетная обработка повысила скорость распознавания рукописных цифр',
      'Выравнивание наклона повысило точность распознавания рукописных цифр',
    ], 2],
    ['sharding', 'На каком этапе разделили таблицу событий по регионам?', [
      'Таблицу событий разделили по регионам при первичной загрузке',
      'Таблицу клиентов разделили по регионам при переносе истории',
      'Таблицу событий объединили по регионам при построении отчёта',
    ], 0],
    ['thermal', 'Какой порог температуры выбрали для отключения ускорителя?', [
      'Для предупреждения о нагреве ускорителя выбрали порог семьдесят градусов',
      'Для отключения процессора выбрали порог девяносто градусов',
      'Порог отключения ускорителя обсудили после температурных испытаний',
    ], null],
    ['dependency', 'Какая зависимость мешала сборке под другую архитектуру?', [
      'При сборке под другую архитектуру обновили библиотеку графики ради новых функций',
      'Сборке под другую архитектуру мешала библиотека обработки звука',
      'При запуске под другую архитектуру не загрузилась библиотека сети',
    ], 1],
    ['fragments', 'Как нашли причину потери фрагментов при передаче файлов?', [
      'Потерю фрагментов при передаче файлов устранили повторной отправкой',
      'Причину потери фрагментов при записи файлов нашли проверкой диска',
      'Сравнение журналов отправителя и получателя выявило причину потери фрагментов при передаче файлов',
    ], 2],
  ]),
];
