// Even rows are stored notes; odd rows are excerpts from prior discussions.
export const holdout: {query:string; passages:string[]; relevant:number[]}[] = [
  {
    query: 'How do we mark uncertain dates in the museum catalogue?',
    passages: [
      'Catalogue dates use the year of creation rather than the year of acquisition.',
      'Put a question mark after a date if the attribution of that year is uncertain.',
      'An unknown artist is listed as Anonymous.',
      'Approximate decades are written as a range of years.',
      'The catalogue uses italic type for exhibition titles.',
    ], relevant: [1],
  },
  {
    query: 'Что помогло убрать горечь из пробной партии мармелада?',
    passages: [
      'Горечь особенно чувствовалась в остывшем мармеладе.',
      'Для следующей партии заказали апельсины другого сорта.',
      'Снизили количество пектина, чтобы мармелад стал мягче.',
      'После удаления белой части кожуры мармелад перестал горчить.',
      'На дегустации подтвердили, что без белого слоя цедры горечь исчезла.',
    ], relevant: [3, 4],
  },
  {
    query: 'В какой момент при пошиве пальто нужно втачивать подкладку?',
    passages: [
      'Подкладку пальто втачиваем после окончательной примерки верха.',
      'При раскрое подкладки оставляем складку на спинке.',
      'Рукава пальто втачиваем до первой примерки.',
      'Для летних жакетов выбираем тонкую вискозу.',
      'Низ подкладки должен быть короче пальто на два сантиметра.',
    ], relevant: [0],
  },
  {
    query: 'Which telescope eyepiece finally let us separate the double star?',
    passages: [
      'We located the double star using the wide field eyepiece.',
      'The shorter eyepiece gave a clear view of the lunar craters.',
      'We planned to try the zoom eyepiece on the double star next.',
      'The tripod stopped wobbling after we tightened the clamp.',
      'Clouds interrupted the first attempt to resolve the pair.',
    ], relevant: [],
  },
  {
    query: 'What breaks a tie in the junior chess league standings?',
    passages: [
      'A drawn league game earns each player half a point.',
      'The senior league breaks ties by number of wins.',
      'For equal junior scores, compare the results of games between the tied players first.',
      'Junior players must record every move until the last five minutes.',
      'Head to head results decide the initial tiebreak in junior standings.',
    ], relevant: [2, 4],
  },
  {
    query: 'Почему в макете путеводителя отказались от трёх колонок?',
    passages: [
      'В трёх колонках длинные названия улиц приходилось переносить по слогам.',
      'Для путеводителя утвердили макет в две колонки.',
      'На обложке заменили фотографию на рисунок.',
      'Три колонки сохранили на странице с расписанием.',
      'Первый макет путеводителя показали на общем собрании.',
    ], relevant: [0],
  },
  {
    query: 'Какая доля голосов нужна для изменения устава кооператива?',
    passages: [
      'Для открытия собрания требуется присутствие половины членов кооператива.',
      'Выборы председателя проходят простым большинством голосов.',
      'Проект изменения устава рассылают за месяц до голосования.',
      'Результаты голосования об изменении устава заносят в протокол.',
      'Вступительный взнос оплачивают в кассе кооператива.',
    ], relevant: [],
  },
  {
    query: 'What made the ceramic glaze crack after firing?',
    passages: [
      'The test tiles cracked only after the kiln cooled.',
      'We blamed uneven drying for the cracks in the unfired clay.',
      'The glaze contracted more than the clay as the tiles cooled, causing the cracks.',
      'We mixed another batch of blue pigment.',
      'The firing log showed the kiln reached the planned temperature.',
    ], relevant: [2],
  },
  {
    query: 'Which parts of a plant specimen should appear in the herbarium photo?',
    passages: [
      'The herbarium label goes in the lower right corner of the sheet.',
      'Photograph the specimen against a neutral grey background.',
      'Dried specimens are stored in folded paper covers.',
      'A scale bar belongs beside each specimen in the photo.',
      'Include the entire stem, the leaves and any flowers in the specimen photo.',
    ], relevant: [4],
  },
  {
    query: 'Какой материал выбрали для настила учебного катка?',
    passages: [
      'Для настила обсуждали фанеру и пластиковые панели.',
      'На учебном катке решили сделать настил из модульных пластиковых плит.',
      'Для бортиков катка заказали фанеру.',
      'В итоговой смете на настил учебной площадки утвердили пластиковые модули.',
      'Прокат коньков перенесли ближе к входу.',
    ], relevant: [1, 3],
  },
  {
    query: 'Как обозначать пропуск слова при расшифровке старых писем?',
    passages: [
      'Сокращения в письмах раскрываем в круглых скобках.',
      'Разрывы строк исходного письма отмечаем косой чертой.',
      'Пропущенное слово в расшифровке заменяем многоточием в квадратных скобках.',
      'На месте каждого пропуска одного слова ставим знак […].',
      'Письма в описи располагаем по датам отправки.',
    ], relevant: [2, 3],
  },
  {
    query: 'How did the stage crew stop the painted backdrop from swaying?',
    passages: [
      'The crew shifted the backdrop to hide a gap in the scenery.',
      'The backdrop stayed still once the crew slid a weighted rod into the bottom hem.',
      'We considered turning off the fans during the opening number.',
      'The lighting crew adjusted the angle of the side lamps.',
      'The painted fabric swayed most during the scene change.',
    ], relevant: [1],
  },
  {
    query: 'How much seam allowance do we leave on the curved edges of quilt blocks?',
    passages: [
      'Straight edges of quilt blocks get a quarter inch seam allowance.',
      'Pin curved edges at the midpoint before stitching.',
      'The outer quilt border is cut two inches wide.',
      'Press curved seams toward the darker fabric.',
      'Use cotton thread for hand quilting.',
    ], relevant: [],
  },
  {
    query: 'Как выяснили, что весы в мастерской показывают лишний вес?',
    passages: [
      'Весы переставили на ровный стол после проверки.',
      'В мастерскую привезли второй комплект гирь.',
      'Для взвешивания краски взяли пустую банку.',
      'Мастер заметил, что стрелка иногда дрожит.',
      'Положили килограммовую гирю, а весы показали на сорок граммов больше.',
    ], relevant: [4],
  },
  {
    query: 'В какой последовательности разбирать задачи на занятии по геометрии?',
    passages: [
      'Домашние задачи проверяем в конце недели.',
      'В начале занятия раздаём линейки и циркули.',
      'На занятии по алгебре сначала решаем уравнения.',
      'На геометрии сначала разбираем построения, затем доказательства.',
      'Каждую задачу по геометрии сопровождаем чертежом.',
    ], relevant: [3],
  },
  {
    query: 'Which change let the violinist hear the piano during rehearsal?',
    passages: [
      'Opening the piano lid halfway made the accompaniment audible to the violinist.',
      'The pianist could hear the violin better after we moved the music stand.',
      'The violinist confirmed that raising the piano lid solved the balance problem.',
      'We marked the rehearsal cuts in the score.',
      'The violinist had trouble hearing the piano in the opening passage.',
    ], relevant: [0, 2],
  },
  {
    query: 'When should a field surveyor record the tide height for each beach transect?',
    passages: [
      'Record the tide height immediately before walking each transect.',
      'Log the wind direction after finishing each transect.',
      'Measure beach slope at every marked stake along the transect.',
      'Use metres above chart datum for tide height.',
      'Take a tide reading at the start of every individual beach transect.',
    ], relevant: [0, 4],
  },
  {
    query: 'Какой сорт груши лучше перенёс перевозку на выставку?',
    passages: [
      'На выставку отправили груши двух сортов в одинаковых ящиках.',
      'На дегустации больше понравилась груша сорта Лада.',
      'После перевозки нашли несколько помятых груш, но сорта не записали.',
      'Яблоки сорта Мелба доехали без повреждений.',
      'Груши сорта Чижовская раньше остальных созрели в саду.',
    ], relevant: [],
  },
  {
    query: 'Какой стороной класть акварельную бумагу в папку после высыхания?',
    passages: [
      'На доске лист крепим шероховатой стороной вверх.',
      'Высохшие акварели складываем в папку рисунком вниз.',
      'Между листами в папке прокладываем кальку.',
      'Во время сушки акварельную бумагу держим горизонтально.',
      'Папки с рисунками храним в закрытом шкафу.',
    ], relevant: [1],
  },
  {
    query: 'What did the volunteers use to count visitors who returned the same day?',
    passages: [
      'Volunteers used a clicker to count first arrivals.',
      'We discussed whether to count people returning after lunch.',
      'The ticket desk moved to the east entrance.',
      'Volunteers counted returning visitors by scanning their wristbands again.',
      'The morning tally excluded staff and volunteers.',
    ], relevant: [3],
  },
  {
    query: 'Which expense category covers a rented projector for a workshop?',
    passages: [
      'Buying a projector goes under equipment purchases.',
      'The workshop room rental goes under venue hire.',
      'Attach the rental receipt to the workshop expense form.',
      'Workshop projector rental belongs under audiovisual hire.',
      'Travel expenses are itemised separately for each speaker.',
    ], relevant: [3],
  },
  {
    query: 'Из-за чего на пробных оттисках сместились красная и синяя краски?',
    passages: [
      'На пробных оттисках красная краска уходила вправо относительно синей.',
      'Лист сдвигался между прогонами из-за ослабленного зажима.',
      'Для пробной печати взяли более плотную бумагу.',
      'Оттенок синей краски изменился после высыхания.',
      'Мастер подтвердил, что люфт зажима нарушил совмещение красок.',
    ], relevant: [1, 4],
  },
  {
    query: 'Как начисляют очки за ничью в групповом этапе викторины?',
    passages: [
      'В финале при ничьей задают дополнительный вопрос.',
      'Победа в группе приносит команде три очка.',
      'При равенстве очков в группе сравнивают число верных ответов.',
      'На обсуждение каждого вопроса викторины даётся минута.',
      'Результат ничейной игры отмечают в турнирной таблице.',
    ], relevant: [],
  },
  {
    query: 'Why did we move the beehives away from the orchard gate?',
    passages: [
      'The flight path from the hives crossed the footpath used by visitors entering the gate.',
      'We moved the beehives to the far end of the orchard on Saturday.',
      'The orchard gate was repaired after a storm.',
      'We moved the tool shed to make space for a trailer.',
      'The new hive stands arrived before the move.',
    ], relevant: [0],
  },
  {
    query: 'What is the house rule for citing a podcast episode with no named host?',
    passages: [
      'For an episode with multiple hosts, list the first two names.',
      'Podcast episode titles appear in quotation marks.',
      'If the host is unnamed, use the podcast producer in the author position.',
      'Cite a guest interview under the name of the interviewer.',
      'The bibliography is sorted by author surname.',
    ], relevant: [2],
  },
  {
    query: 'Сколько кругов удалось пройти на одном заряде опытного велосипеда?',
    passages: [
      'На одном заряде опытный велосипед прошёл восемь полных кругов.',
      'Планировали проехать на одном заряде десять кругов.',
      'Серийный велосипед остановился после шестого круга.',
      'В журнал испытаний внесли восемь кругов до разрядки опытного образца.',
      'На последнем круге испытатель снизил скорость.',
    ], relevant: [0, 3],
  },
  {
    query: 'Где на чертеже детали указывать шероховатость необработанных поверхностей?',
    passages: [
      'Размеры детали выносим за пределы основного контура.',
      'На обработанных поверхностях знак шероховатости ставим на линии контура.',
      'Материал детали записываем в основной надписи чертежа.',
      'Для чертежей сборок используем отдельную рамку.',
      'Общую шероховатость необработанных поверхностей указываем в правом верхнем углу чертежа.',
    ], relevant: [4],
  },
  {
    query: 'What was the final price agreed for framing each photograph?',
    passages: [
      'The framer initially quoted thirty pounds per photograph.',
      'We agreed on twelve pounds per photograph for printing.',
      'The final frame size was agreed at the gallery meeting.',
      'We asked for a discount on framing the entire collection.',
      'The photographs will hang in the entrance hall.',
    ], relevant: [],
  },
  {
    query: 'What signal tells rowers to stop immediately during a practice outing?',
    passages: [
      'One short whistle tells rowers to start the next interval.',
      'Three sharp whistle blasts mean stop rowing immediately.',
      'During practice the coach signals an emergency stop with three short blasts.',
      'A raised paddle signals that a crew is ready to launch.',
      'Practice crews meet beside the boathouse.',
    ], relevant: [1, 2],
  },
  {
    query: 'Чем в итоге заменили молоко в тесте для постных блинов?',
    passages: [
      'На первой пробе хотели заменить молоко овсяным напитком.',
      'Для начинки постных блинов выбрали яблоки.',
      'В окончательном рецепте тесто для блинов замесили на минеральной воде вместо молока.',
      'В тесте для булочек молоко заменили кокосовым напитком.',
      'Постные блины пекли на чугунной сковороде.',
    ], relevant: [2],
  },
  {
    query: 'Когда по правилам кружка можно снять зажимы после склейки деревянной рамы?',
    passages: [
      'Зажимы с деревянной рамы снимаем через сутки после склейки.',
      'Излишки клея убираем через десять минут после сборки рамы.',
      'Перед склейкой рамы проверяем обе диагонали.',
      'Шлифовать собранную раму разрешается через двое суток.',
      'Склеенную раму держим под зажимами полные двадцать четыре часа.',
    ], relevant: [0, 4],
  },
  {
    query: 'Which change made the board game easier for new players to learn?',
    passages: [
      'Longtime players preferred the more complex scoring system.',
      'We shortened the game by removing the last round.',
      'The new players struggled to remember the order of turns.',
      'A sample turn on the reference card helped beginners learn the rules faster.',
      'First time players needed fewer explanations once the card showed a worked turn.',
    ], relevant: [3, 4],
  },
  {
    query: 'What is the minimum age for borrowing a tandem bike without an adult?',
    passages: [
      'Children under ten must ride on the rear seat of a tandem.',
      'Solo bike rentals without an adult are available from age sixteen.',
      'An adult may borrow a tandem with a child who can reach the pedals.',
      'Tandem rentals require a refundable deposit.',
      'The rental desk closes at sunset.',
    ], relevant: [],
  },
  {
    query: 'Как определили глубину трещины в каменной плите?',
    passages: [
      'Длину трещины в плите измерили гибкой лентой.',
      'Для оценки глубины трещины провели ультразвуковое обследование плиты.',
      'Каменную плиту перенесли на подставку для осмотра.',
      'На снимке отметили направление трещины.',
      'Для заделки трещины подобрали состав в цвет камня.',
    ], relevant: [1],
  },
  {
    query: 'Как подписывать образцы воды, взятые на разной глубине в одной точке?',
    passages: [
      'Каждой точке отбора воды присваиваем буквенный код.',
      'Глубину водоёма измеряем перед первым отбором проб.',
      'К коду точки на каждой бутылке дописываем глубину отбора пробы в метрах.',
      'Пробы грунта нумеруем в порядке поступления.',
      'Образцы воды перевозим в непрозрачном контейнере.',
    ], relevant: [2],
  },
  {
    query: 'Which route did the guide take after the footbridge closed?',
    passages: [
      'The guide took the riverside path on the morning before the closure.',
      'We marked the closed footbridge on the printed map.',
      'The guide considered both the hill trail and the ferry crossing.',
      'The second group crossed the river by ferry before the closure.',
      'The guide led us over the hill trail once the bridge was shut.',
    ], relevant: [4],
  },
  {
    query: 'Where do we place the stress mark in our pronunciation glossary?',
    passages: [
      'Place the stress mark immediately before the stressed syllable.',
      'A dot marks the boundary between unstressed syllables.',
      'Glossary entries list the regional pronunciation after the standard form.',
      'In our glossary the mark for stress precedes the whole syllable, not just its vowel.',
      'The glossary is arranged alphabetically by headword.',
    ], relevant: [0, 3],
  },
  {
    query: 'Почему жюри отменило штраф за выход за границу площадки?',
    passages: [
      'Судья назначил штраф за выход за линию во втором раунде.',
      'После просмотра записи жюри отменило штраф за выход за границу площадки.',
      'Тренер просил отменить штраф из-за плохо видимой разметки.',
      'Другой штраф сняли из-за ошибки при подсчёте очков.',
      'Разметку площадки обновили перед финалом.',
    ], relevant: [],
  },
  {
    query: 'Какие данные об исполнителе нужно печатать в программе сольного концерта?',
    passages: [
      'В программе оркестра печатаем фамилию дирижёра.',
      'Под названием каждого произведения указываем год его создания.',
      'Фотографию солиста для афиши берём из пресс-кита.',
      'В программе сольного концерта указываем полное имя исполнителя и его инструмент.',
      'Вход в зал открывается за полчаса до концерта.',
    ], relevant: [3],
  },
  {
    query: 'How did the garden team keep birds from eating the newly sown peas?',
    passages: [
      'The gardeners stretched fine mesh over the pea beds to keep the birds out.',
      'The team covered the strawberries with straw to retain moisture.',
      'The team confirmed that netting stopped birds from taking the pea seeds.',
      'The first row of peas was sown beside the fence.',
      'Birds had eaten most of the seeds in the uncovered beds.',
    ], relevant: [0, 2],
  },
];
