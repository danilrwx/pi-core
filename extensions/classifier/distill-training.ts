// Entirely fictional. Even rows are memory queries, odd rows are session searches.
const services = [
  'Amberfin', 'Birchloop', 'Cedarbell', 'Dunepod', 'Emberfox', 'Frostpear', 'Glimveil', 'Hazelraft',
  'Ivorykite', 'Jadepond', 'Kelpwing', 'Larchbay', 'Mistplum', 'Northbud', 'Opalfern', 'Pineglow',
  'Quartzbee', 'Reednest', 'Snowfig', 'Thornlark',
];

// Adjacent pairs concern similar but independently configurable properties.
type Topic = [questions: string[], descriptions: string[], values: string[]];
const en: Topic[] = [
  [['Where does S read its main configuration?', 'Which settings file does S load on startup?'],
   ['S reads settings from V.', 'The primary config for S is V.', 'S loads V at boot for its settings.'],
   ['core.toml', 'app.yaml', 'main.ini', 'service.conf']],
  [['Where does S write its diagnostic log?', 'Which file holds the runtime logs for S?'],
   ['S sends diagnostics to V.', 'The runtime log for S is V.', 'S writes log entries into V.'],
   ['events.log', 'worker.log', 'trace.log', 'runtime.log']],
  [['When does the daily import start in S?', 'At what time does S pull the daily feed?'],
   ['S starts its daily import at V.', 'The feed is pulled into S at V.', 'S fetches new records daily at V.'],
   ['01:15 UTC', '06:40 UTC', '12:30 UTC', '22:10 UTC']],
  [['When is the daily export scheduled for S?', 'What time does S send the outbound batch?'],
   ['S exports records at V daily.', 'The outgoing batch leaves S at V.', 'S sends the daily extract at V.'],
   ['03:20 UTC', '08:45 UTC', '15:50 UTC', '21:00 UTC']],
  [['Who owns the code for S?', 'Which team maintains the S codebase?'],
   ['Team V maintains S.', 'Code ownership for S rests with team V.', 'Team V looks after the S sources.'],
   ['Orchid', 'Copper', 'Meadow', 'Lilac']],
  [['Which team approves releases of S?', 'Who signs off on deployments for S?'],
   ['Team V approves S releases.', 'Deploying S requires approval from team V.', 'Team V signs off on S rollouts.'],
   ['Poppy', 'Cobalt', 'Willow', 'Pearl']],
  [['How long are backups of S retained?', 'When do saved snapshots of S expire?'],
   ['S keeps snapshots for V days.', 'Backups of S expire after V days.', 'S removes copies older than V days.'],
   ['7', '14', '30', '60']],
  [['How often does S create a backup?', 'What is the interval between snapshots of S?'],
   ['S saves a snapshot every V hours.', 'Backups of S run at V-hour intervals.', 'S makes a fresh copy every V hours.'],
   ['2', '4', '6', '12']],
  [['What is the connection timeout for S?', 'How long will S wait to establish a connection?'],
   ['S allows V seconds to connect.', 'The dial timeout for S is V seconds.', 'S stops trying to connect after V seconds.'],
   ['3', '5', '8', '15']],
  [['What is the read timeout for S?', 'How long can S wait for data on an open connection?'],
   ['S limits socket reads to V seconds.', 'The read deadline for S is V seconds.', 'S gives up after V seconds without incoming data.'],
   ['10', '20', '45', '90']],
];
const ru: Topic[] = [
  [['Из какого файла S читает настройки при запуске?', 'Где хранится основная конфигурация S?'],
   ['S загружает настройки из V.', 'Основной конфиг S лежит в V.', 'При запуске S читает параметры из V.'], en[0][2]],
  [['Куда S пишет диагностические сообщения?', 'В каком файле искать журнал работы S?'],
   ['S пишет журнал в V.', 'Для логов S используется файл V.', 'Диагностика S попадает в V.'], en[1][2]],
  [['Во сколько S начинает ежедневный импорт?', 'Когда S забирает данные из входящей ленты?'],
   ['S начинает импорт в V.', 'Входящая лента поступает в S в V.', 'Каждый день в V сервис S загружает новые записи.'], en[2][2]],
  [['Когда S выгружает данные за день?', 'На какое время назначен ежедневный экспорт из S?'],
   ['S отправляет выгрузку в V.', 'Экспорт из S стартует в V.', 'В V сервис S передаёт исходящий пакет за день.'], en[3][2]],
  [['Кто отвечает за исходный код S?', 'Какая команда сопровождает кодовую базу S?'],
   ['Код S поддерживает команда V.', 'За исходники S отвечает команда V.', 'Сопровождение кода S поручено команде V.'], en[4][2]],
  [['Кто согласовывает выпуск новых версий S?', 'Чьё одобрение нужно для развёртывания S?'],
   ['Релизы S согласует команда V.', 'Для выкладки S нужно согласие команды V.', 'Команда V одобряет выпуск версий S.'], en[5][2]],
  [['Каков срок хранения резервных копий S?', 'Через сколько дней удаляют старые снимки S?'],
   ['Снимки S хранятся V дней.', 'Резервные копии S удаляют через V дней.', 'Для копий S установлен срок хранения V дней.'], en[6][2]],
  [['Как часто создаются резервные копии S?', 'Какой интервал между снимками S?'],
   ['Для S делают снимок раз в V ч.', 'Период резервного копирования S — V ч.', 'Новые копии S создают с интервалом V ч.'], en[7][2]],
  [['Какой таймаут подключения задан для S?', 'Сколько времени S отводит на установку соединения?'],
   ['На подключение S отводится V с.', 'S ждёт установки соединения не дольше V с.', 'Таймаут подключения у S равен V с.'], en[8][2]],
  [['Как долго S ждёт данные после подключения?', 'Какое ограничение по времени задано для чтения из сокета в S?'],
   ['Таймаут чтения у S равен V с.', 'На чтение из сокета S даёт V с.', 'S прекращает чтение через V с без новых данных.'], en[9][2]],
];

let seed = 0x7a35bc91;
function random(n: number) {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) % n;
}
function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function generate(russian: boolean) {
  const topics = russian ? ru : en;
  const scopes = russian ? ['Рабочая среда', 'Тестовая среда'] : ['Production', 'Staging'];
  const order = shuffle(services.flatMap((_, service) => topics.map((_, topic) => ({service, topic}))));
  const counts = shuffle(order.map((_, i) => i % 3));
  return order.map(({service, topic}, i) => {
    const scope = random(2);
    const other = (service + 1 + random(services.length - 1)) % services.length;
    const distant = (topic - topic % 2 + 2 + random(topics.length - 2)) % topics.length;
    const questions = topics[topic][0];
    const query = `${scopes[scope]}: ${questions[random(questions.length)].replace(/\bS\b/g, services[service])}`;
    function passage(s: number, t: number, env: number, variant: number) {
      const [, descriptions, values] = topics[t];
      const value = values[(s + t + env) % values.length];
      const text = descriptions[variant].replace(/\bS\b/g, services[s]).replace(/\bV\b/g, value);
      return random(2) ? `${scopes[env]}: ${text}` : `${text} (${scopes[env]})`;
    }
    const variants = shuffle([0, 1, 2]);
    const passages = [
      passage(service, topic ^ 1, scope, random(3)),
      passage(other, topic, scope, random(3)),
      passage(other, distant, random(2), random(3)),
      passage(service, topic, counts[i] ? scope : 1 - scope, variants[0]),
      counts[i] === 2 ? passage(service, topic, scope, variants[1]) : passage(service, distant, scope, random(3)),
    ];
    return {query, passages: shuffle(passages)};
  });
}

const english = generate(false);
const russian = generate(true);
export const training: {query:string; passages:string[]}[] = [];
for (let i = 0; i < english.length; i += 2) {
  const [first, second] = random(2) ? [english, russian] : [russian, english];
  training.push(first[i], second[i], second[i + 1], first[i + 1]);
}
