export interface RankingCase {
  id: string;
  feature: 'memory';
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
];
