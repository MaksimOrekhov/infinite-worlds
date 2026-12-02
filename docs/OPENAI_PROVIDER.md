# OpenAI и локальный бюджет

По умолчанию Infinite Worlds использует бесплатный mock. Для подготовки базы остановите приложение и выполните `pnpm db:migrate`. Миграция 0003 добавляет финансовый журнал и сохраняет старые кампании и историю миграций. Обычная разработка и CI работают без ключей на Linux x64, Windows x64, macOS Intel и Apple Silicon.

## Включение и параметры

После отдельного согласования расходов настройте серверное окружение по `.env.example`. `IW_NARRATIVE_PROVIDER=openai` включает поставщика явно. Ключ остаётся на сервере. Используйте отдельный OpenAI Project для Infinite Worlds, чтобы проще сверять расходы. `IW_OPENAI_TARIFF=openai-standard-2026-12-02` подтверждает версию тарифов, `IW_OPENAI_TIER` допускает только `default`. Модели и effort задаются независимо на двух этапах.

| Модель          | Вход | Cached input | Выход | Запись кеша 30 мин / 12 ч |
| --------------- | ---: | -----------: | ----: | ------------------------: |
| `gpt-6-luna`    | 0,10 |         0,01 |  0,50 |              0,125 / 0,25 |
| `gpt-6.1-terra` | 1,00 |         0,05 |  5,00 |               1,25 / 2,50 |
| `gpt-6.2-sol`   | 2,00 |         0,10 | 10,00 |               2,50 / 5,00 |

USD за миллион токенов, Standard, короткий контекст, проверено 2 декабря 2026 года. При входе свыше 272 000 токенов ставки входа и кеша удваиваются, выход стоит в 1,5 раза дороже. Все три модели поддерживают `low`, `medium`, `high`, `xhigh`, `max`. Luna и Terra также поддерживают `none`. Начальные значения — Luna `low` для интерпретации и Terra `low` для повествования. Sol `low` — кандидат для более сложных сцен. Дополнительная модель требует зарегистрированного тарифа и проверенных параметров поставщика, игровой движок от ID модели не зависит. Возвращённая модель должна совпасть с запрошенной. Доступ конкретного аккаунта проверяется отдельно. [Официальные тарифы](https://developers.openai.com/api/docs/pricing) · [Модели и effort](https://developers.openai.com/api/docs/guides/deployment-checklist#set-up-reasoningeffort)

`IW_OPENAI_INPUT_TOKENS` ограничивает вход до 4096 токенов, `IW_OPENAI_INTERPRET_OUTPUT` — выход до 1024, `IW_OPENAI_NARRATE_OUTPUT` — до 2048. Таймауты можно уменьшить переменными `IW_OPENAI_DEADLINE_MS` (60 000), `IW_OPENAI_CALL_MS` (25 000), `IW_OPENAI_CONNECT_MS` (5000), `IW_OPENAI_IDLE_MS` (15 000), `IW_OPENAI_LEASE_MS` (20 000) и `IW_OPENAI_RENEW_MS` (5000). `IW_OPENAI_MAX_ATTEMPTS` — до двух попыток, `IW_OPENAI_CONCURRENCY` — один одновременно отправленный или потенциально всё ещё исполняющийся запрос. Автоматические повторы SDK отключены.

## Безопасный первый запуск

OpenAI подтверждает, что `POST /v1/responses/input_tokens` бесплатен и не расходует обычную квоту inference модели. Генерация через `POST /v1/responses` тарифицируется отдельно. `IW_OPENAI_TOKEN_COUNT_TERMS` сохраняет ссылку на это подтверждение в конфигурации и аудите динамического подсчёта. [Подтверждение OpenAI](https://help.openai.com/en/articles/4936856-understanding-and-counting-tokens) · [Контракт endpoint](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count)

**Бюджет ниже предложен к утверждению.** Команды, которые обращаются к OpenAI, выполняются только после отдельного разрешения владельца, включая бесплатный подсчёт. До этого доступны подготовка конфигурации и dry-run.

### Проект и серверный ключ

1. В [OpenAI API Platform](https://platform.openai.com/) владелец организации выбирает нужную организацию и в переключателе проектов нажимает **Create project**. Создайте проект `Infinite Worlds Pilot` с глобальным размещением для используемого приложением хоста `api.openai.com`. Запишите ID проекта и начальный остаток расходов. В **Limits → Model usage** проверьте доступность `gpt-6-luna`, `gpt-6.1-terra` и `gpt-6.2-sol`. При отсутствии одной из моделей приостановите соответствующий этап. [Управление проектами](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)
2. В настройках проекта откройте **Members → + Service account** и создайте `infinite-worlds-pilot`. Сохраните выданный ключ в игнорируемом файле `.local/openai-pilot.env` с доступом только для владельца. В **API Keys** ограничьте ключ записью для Responses и подсчёта входа в пределах доступных в интерфейсе разрешений. Используйте ключ только в серверных командах этого проекта. [Разрешения ключей](https://help.openai.com/en/articles/8867743-assign-api-key-permissions) · [Хранение ключей](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety)
3. В **Limits** установите лимит проекта $1 и оповещения о расходах, если эти значения доступны. При наличии **Enforce a hard limit** включите его после согласования. Данные и блокировка на стороне OpenAI могут запаздывать, поэтому лимиты SQLite остаются обязательными. [Лимиты проектов](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform#set-spend-limits-and-alerts)

### Конфигурация и лимиты

Все команды ниже выполняются из корня репозитория в POSIX-совместимой оболочке, например zsh. Соберите контракты командой `pnpm --filter @infinite-worlds/contracts build`. Для обоих запусков используйте одну машину и сохраняйте журналы. Запускайте пилот в отдельной оболочке без `CI` и `INFINITE_WORLDS_BROWSER_TEST`. Уже экспортированные переменные, включая ключ и идентификаторы организации и проекта, имеют приоритет над `--env-file`. Уберите конфликтующие значения перед запуском.

Общие значения в `.local/openai-pilot.env`. Впишите выданный ключ локально.

```dotenv
OPENAI_API_KEY=
IW_NARRATIVE_PROVIDER=openai
IW_OPENAI_TARIFF=openai-standard-2026-12-02
IW_OPENAI_TIER=default
IW_OPENAI_INPUT_TOKENS=4096
IW_OPENAI_INTERPRET_OUTPUT=1024
IW_OPENAI_NARRATE_OUTPUT=2048
IW_OPENAI_MAX_ATTEMPTS=1
IW_OPENAI_CONCURRENCY=1
```

| Назначение | Журнал SQLite                         | На запрос | На ход | На кампанию и приложение |
| ---------- | ------------------------------------- | --------: | -----: | -----------------------: |
| Benchmark  | `.local/data/openai-benchmark.sqlite` |    $0,031 | $0,031 |                    $0,46 |
| Игра       | `.local/data/infinite-worlds.sqlite`  |     $0,02 |  $0,02 |                    $0,44 |
| Запас      | Остаётся вне обоих журналов           |         — |      — |                    $0,10 |

Предложенные лимиты двух журналов дают $0,90 активного бюджета. Запас $0,10 не распределяйте без отдельного согласования. Запускайте этапы последовательно и сверяйте уже подтверждённые расходы и открытые резервы. Суммы в каждом журнале накопительные. Для игры Luna + Terra полный свободный ход резервирует до $0,016384, а готовый выбор использует только Terra и резервирует до $0,015360. Самый дорогой запрос benchmark при заданных лимитах резервирует $0,030720. Все значения рассчитаны для Standard и холодной записи кеша на 30 минут. SDK выполняет каждое обращение без автоматического повтора. В пилоте допускается одна попытка на ход.

### Benchmark после разрешения

Файл аттестаций нужен для проверки бюджета всей серии до первой генерации. Игровой динамический режим его не заменяет. Подготовьте манифест локально, без ключа и сети.

```sh
umask 077
mkdir -p .local
IW_NARRATIVE_PROVIDER=mock pnpm ai:benchmark --emit-count-inputs > .local/openai-benchmark-inputs.json
```

После разрешения на подсчёт выполните следующую команду. Она отправляет ровно один запрос подсчёта для каждого уникального входа из манифеста, до 32 обращений, сверяет границу 4096 и сохраняет число токенов по SHA-256 запроса. Она останавливается при ошибке, не повторяет запрос и создаёт файл аттестаций только после полного подсчёта. Вывод в отдельном локальном журнале сохраняет время, хеш, модель, статус и идентификатор обращения, если OpenAI его возвращает.

```sh
node --env-file=.local/openai-pilot.env --input-type=module - <<'JS' >> .local/openai-benchmark-counts.jsonl
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const destination = '.local/openai-verified-counts.json'
const apiKey = process.env.OPENAI_API_KEY
const manifest = JSON.parse(readFileSync('.local/openai-benchmark-inputs.json', 'utf8'))
if (existsSync(destination) || !apiKey || !manifest.dryRun ||
    manifest.generations !== 32 || manifest.cases.length !== 32 ||
    manifest.tariff !== 'openai-standard-2026-12-02' ||
    manifest.cases.some(({ digest, model, countInput }) =>
      !/^[0-9a-f]{64}$/.test(digest) || countInput?.model !== model)) {
  throw new Error('Проверьте ключ, dry-run и путь для нового файла аттестаций')
}

const counts = {}
for (const { digest, model, countInput } of manifest.cases) {
  if (Object.hasOwn(counts, digest)) continue
  const stamp = { at: new Date().toISOString(), digest, model }
  console.log(JSON.stringify({ ...stamp, event: 'count_requested' }))
  const response = await fetch('https://api.openai.com/v1/responses/input_tokens', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(countInput),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  console.log(JSON.stringify({ ...stamp, event: 'count_response',
    status: response.status, requestId: response.headers.get('x-request-id') }))
  if (!response.ok) throw new Error('Подсчёт отклонён: HTTP ' + response.status)
  const { input_tokens } = await response.json()
  if (!Number.isSafeInteger(input_tokens) || input_tokens < 1 || input_tokens > 4096) {
    throw new Error('Вход не подтверждён в пределах 4096 токенов: ' + digest)
  }
  counts[digest] = input_tokens
  console.log(JSON.stringify({ ...stamp, event: 'count_verified', input_tokens }))
}
writeFileSync(destination, JSON.stringify({
  source: 'responses.input_tokens', tariff: manifest.tariff, counts,
}), { flag: 'wx', mode: 0o600 })
JS
```

Задайте в `.local/openai-benchmark.env` отдельные лимиты в nanoUSD. Бюджет $0,46 покрывает сухую верхнюю оценку $0,458752 на новом журнале. Если журнал уже использовался, предварительная проверка учтёт ранее занятый бюджет. Сохраните журнал и остановитесь, если проверка отклонит серию.

```dotenv
IW_OPENAI_REQUEST_NANOUSD=31000000
IW_OPENAI_TURN_NANOUSD=31000000
IW_OPENAI_CAMPAIGN_NANOUSD=460000000
IW_OPENAI_APPLICATION_NANOUSD=460000000
IW_OPENAI_VERIFIED_COUNTS_FILE=.local/openai-verified-counts.json
```

Только после разрешения на генерации запустите серию. Benchmark самостоятельно мигрирует свой файл SQLite. При прерывании сохраните отчёт и журнал для сверки перед любым повторным запуском.

```sh
IW_BENCHMARK_APPROVED=1 node --env-file=.local/openai-pilot.env --env-file=.local/openai-benchmark.env \
  apps/server/src/ai/benchmark.ts --run --max-generations 32 --budget-nanousd 460000000 \
  > ".local/openai-benchmark-results-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
```

### Игра после разрешения

Задайте в `.local/openai-game.env` динамическую верификацию и отдельные лимиты. Уберите `IW_OPENAI_VERIFIED_COUNTS_FILE` из окружения игрового процесса. Подсчёт выполняется перед каждой генерацией для тех же полей входа, схемы и параметров модели. Аудит игры хранит запрос подсчёта, результат и задержку. Если верификатор недоступен, ответ некорректен или вход больше 4096 токенов, генерация блокируется.

```dotenv
IW_OPENAI_INTERPRET_MODEL=gpt-6-luna
IW_OPENAI_NARRATE_MODEL=gpt-6.1-terra
IW_OPENAI_INTERPRET_EFFORT=low
IW_OPENAI_NARRATE_EFFORT=low
IW_OPENAI_TOKEN_COUNT_POLICY=verified-free
IW_OPENAI_TOKEN_COUNT_TERMS=https://help.openai.com/en/articles/4936856-understanding-and-counting-tokens
IW_OPENAI_REQUEST_NANOUSD=20000000
IW_OPENAI_TURN_NANOUSD=20000000
IW_OPENAI_CAMPAIGN_NANOUSD=440000000
IW_OPENAI_APPLICATION_NANOUSD=440000000
```

После benchmark сверяйте его расходы отдельно и запускайте игру. Остановите предыдущий экземпляр приложения перед миграцией.

```sh
pnpm db:migrate
node --env-file=.local/openai-pilot.env --env-file=.local/openai-game.env scripts/dev.mts
```

Откройте `http://127.0.0.1:5173`, заведите одну тестовую кампанию и проверьте режим и начальное состояние бюджета локальными GET-запросами.

```sh
curl -fsS http://127.0.0.1:3001/api/narrative/settings
curl -fsS http://127.0.0.1:3001/api/usage
```

Начните с одного готового выбора. После подтверждения сцены и сверки расхода проверьте одно свободное действие. При блокировке бюджета или несовпадении политики сохраните журнал и остановите пилот для сверки. Для возврата в mock остановите процесс с файлами пилота и запустите `IW_NARRATIVE_PROVIDER=mock pnpm dev`.

### Сверка после каждого этапа

1. Запишите интервал этапа в UTC. Для benchmark используйте поля `metrics` записей `sample` и запись `totals` из `.local/openai-benchmark-results-*.jsonl`, для игры — итоговый `GET /api/usage` или диагностику расходов в настройках. Сравните подтверждённую сумму, активный резерв и неизвестный расход с исходным состоянием соответствующего журнала. После остановки приложения выполните `pnpm ai:ledger list --benchmark` для benchmark или `pnpm ai:ledger list` для игры, чтобы найти незавершённые и неоценённые операции.
2. Сверьте фактические input, cached input, output и reasoning по `usage_records` соответствующей базы и отчёту benchmark. Reasoning уже входит в output. Подсчёты benchmark учтены в `.local/openai-benchmark-counts.jsonl`, игровые подсчёты показывает `pnpm ai:ledger counts`. Эти обращения учитываются отдельно от генераций.
3. В **Analytics → Usage** выбранного проекта проверьте токены и стоимость по интервалу UTC, моделям и ключу, где доступен такой фильтр. Сверьте суммарный Spend проекта с суммой двух локальных журналов. При задержке отчёта, расхождении, неизвестном начислении или неожиданной модели приостановите следующий этап до сверки. Ручная сверка операции требует подтверждения её суммы и завершения. [Сверка Usage и Spend](https://help.openai.com/en/articles/10478918-reviewing-api-usage-and-costs)

Для сверки отдельных операций можно выгрузить строки SQLite через `sqlite3` в режиме только чтения. Для benchmark замените путь на `.local/data/openai-benchmark.sqlite`.

```sh
sqlite3 -header -csv 'file:.local/data/infinite-worlds.sqlite?mode=rw' <<'SQL'
  PRAGMA query_only = ON;
  SELECT datetime(sent_at / 1000, 'unixepoch') AS sent_utc,
         provider_request_id, provider_response_id, actual_model, service_tier,
         input_tokens, cached_input_tokens, cache_write_30m, cache_write_12h,
         output_tokens, reasoning_tokens, actual_nano, billing_state
  FROM usage_records
  WHERE sent_at IS NOT NULL
  ORDER BY sent_at;
SQL
```

### Если условия подсчёта изменятся

При недоступности официального подтверждения выключите `verified-free` и оставьте динамические запросы в mock. Консервативная верхняя оценка свободного хода по полному опубликованному максимуму 922 000 входных токенов каждой модели, выходу 1024/2048 и холодному кешу 30 минут составляет $0,231268 для Luna и $2,320360 для Terra, всего $2,551628. Такой расчёт выходит за бюджет пилота и не подтверждает соблюдение лимита 4096 для конкретного запроса. [Лимиты Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Лимиты Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) · [Тарифы](https://developers.openai.com/api/docs/pricing)

## Финансовый журнал и сверка

Деньги хранятся в целых nanoUSD, расчёт выполняется через bigint. Переменные `IW_OPENAI_REQUEST_NANOUSD`, `IW_OPENAI_TURN_NANOUSD`, `IW_OPENAI_CAMPAIGN_NANOUSD` и `IW_OPENAI_APPLICATION_NANOUSD` обязательны. Общая политика закрепляется в базе и сверяется между процессами. Для свободного хода SQLite удерживает сумму двух этапов атомарно до отправки первого запроса. Для готового выбора резервируется только рассказчик.

Атомарный переход `reserved → dispatching` сверяет аренду, владельца, попытку, модель, тариф, границу и лимиты. Просроченный `reserved` можно закрыть как неотправленный. Просроченный `dispatching` становится `unknown`: деньги и потенциально занятый слот удерживаются. Ответ с известным usage, но неизвестной ценой остаётся в `unpriced`. Доказанный расход сохраняется независимо от результата хода. Поздний отчёт дополняет запись и сохраняет ранее установленные идентификаторы запроса и ответа, модель, tier и usage. Идентичный повтор идемпотентен, противоречивый отклоняется без освобождения резерва. Когда для `unpriced` появляются недостающие данные, стоимость определяется по исходной версии тарифа. Исторический тариф автоматически не заменяется. Аудит фиксирует состояние до перехода, принятые сведения и начисление. Перерасход, неожиданная модель или tier останавливают дальнейшие отправки. В цене входа cached read и cache write вычитаются из общего входа до применения соответствующих ставок. Reasoning уже входит в выход.

Локальные команды после остановки приложения:

```sh
pnpm ai:ledger list
pnpm ai:ledger reconcile <campaignId> <operationId> <фактические-nanoUSD> --evidence "Источник и основание сверки"
pnpm ai:ledger unblock --evidence "Причина блокировки проверена"
pnpm ai:ledger configure --evidence "Подтверждённое изменение лимитов"
```

Команда `list` выводит внутренние идентификаторы для сверки. `reconcile` освобождает слот только по проверенному доказательству завершения и суммы. Значение 0 допустимо при доказанном отсутствии начисления; неизвестный расход остаётся удержанным. Агрегаты OpenAI по проекту не подтверждают стоимость конкретной операции без дополнительной сверки. Все переходы и ручные решения остаются в аудиторском журнале. Добавьте `--benchmark` для отдельной базы эксперимента. [Данные о расходах OpenAI](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs)

Суммы ограничены общим журналом конкретного файла SQLite. Разные компьютеры, новые файлы и восстановленные backup требуют отдельного учёта. После восстановления старой копии оставьте режим mock до сверки операций после даты копии. Локальный бюджет не гарантирует сумму счёта OpenAI.

## Обработка хода и данные

Выбор использует сохранённый план и вызывает только рассказчика. Свободный ввод проходит интерпретацию, доменную валидацию и симуляцию, затем повествование. Модель получает видимые цели или публичные исходы с коротким контекстом, без Story Bible и закрытых знаний. Движок определяет результаты, идентичность говорящего, место и раскрытие улик. Рассказчик может выразительно описывать подтверждённый переход, появление NPC, поручение или развязку. Улики остаются отдельными проверенными блоками. Канонический текст добавляется при пропуске или отбрасывании обязательной строки. Художественные реплики и описания проверяются по ссылкам, формату, явным противоречиям конкретному исходу и совпадениям с закрытыми фразами. Локальные проверки не доказывают смысловую корректность свободного текста: возможны нераспознанные противоречия и перефразированные спойлеры. Отдельный Critic не вызывается.

POST возвращает 202 после сохранения попытки и регистрации исполнителя. SSE отдаёт только этапы обработки с номером попытки и порядком. Клиент проверяет окончательный статус через HTTP и показывает сцену после атомарного commit. Восстановление соединения не повторяет платный запрос. Для запросов Responses используется `store: false`. Это не отменяет применимые журналы abuse monitoring и правила удержания данных OpenAI. [Управление данными](https://developers.openai.com/api/docs/guides/your-data)

## Benchmark

```sh
pnpm ai:benchmark
pnpm ai:benchmark --emit-count-inputs
```

Dry-run — режим по умолчанию. Он печатает 8 фиксированных входов интерпретации для Luna и Terra и 8 наборов публичных исходов для Terra и Sol, SHA-256 и условную верхнюю оценку **$0,458752 на 32 генерации**. Ноль вспомогательных HTTP-вызовов. Оценка предполагает проверенный вход не больше 4096 токенов, утверждённые лимиты вывода и ставки Standard с резервом на холодный кеш. После отдельного согласования живого эксперимента запуск требует `IW_BENCHMARK_APPROVED=1`, OpenAI-конфигурацию, подтверждения всех входов, `--run --max-generations 32 --budget-nanousd <лимит>`. JSON-отчёт содержит фактический план после доменной валидации и симуляции на фиксированном снимке. Для рассказчика отчёт отдельно содержит исходный текст ответа, результат production-валидации, итоговые блоки игрока, принятые, отклонённые и заменённые строки, частоту fallback, usage, TTFT, полную задержку и стоимость. Исходный текст доступен только в локальном отчёте benchmark. Отдельная SQLite эксперимента имеет тот же финансовый контроллер и учитывается отдельно от игровой базы. После изменения промпта или снимка сценария сформируйте новый dry-run: прежние подтверждения по хешам перестают соответствовать запросам.

Снимки и публичные события получаются выполнением действий реальным движком. Интерпретация различает допустимость плана и совпадение с ожидаемым игровым результатом. Некоторые случаи допускают альтернативы, например перестановку параллельных поручений или разделение ожидания. Зависимость перехода от успешного разговора проверяется отдельно. При ручном ревью сравните связность прозы, соответствие исходам и отсутствие спойлеров. Снимки AI-статусов и диагностики можно собрать бесплатно через `IW_REVIEW_SCREENSHOTS=1 pnpm test:smoke --grep 'AI stages|OpenAI admission'`; они сохраняются в `.local/review/issue-5/`.
