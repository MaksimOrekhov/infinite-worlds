# Infinite Worlds

Локальная однопользовательская Narrative RPG для браузера. Игрок задаёт параметры кампании, принимает решения и исследует мир через сцены и интерактивные артефакты.

В рамках [Issue #1](https://github.com/MaksimOrekhov/infinite-worlds/issues/1) доступны стартовый экран и проверка связи с локальным API.

[Issue #2](https://github.com/MaksimOrekhov/infinite-worlds/issues/2) добавляет локальное хранилище кампаний, общие публичные контракты и команды обслуживания SQLite. Процедуры миграции, резервного копирования и восстановления описаны в [документации хранилища](docs/STORAGE.md).

[Issue #3](https://github.com/MaksimOrekhov/infinite-worlds/issues/3) добавляет игровой цикл и две тестовые кампании через локальный HTTP API. Перед вызовом маршрутов кампаний выполните `pnpm db:migrate`. Команды и примеры прохождения описаны в [документации игрового цикла](docs/GAME_LOOP.md).

## Локальный запуск

Нужны Node.js **26.14.0** и pnpm **12.25.1**. Версии закреплены в `.node-version` и `package.json`. Можно использовать существующий менеджер версий или разместить инструменты в локальном каталоге проекта.

### Windows (PowerShell)

Скачайте ZIP-архив нужной архитектуры со [страницы Node.js 26.14.0](https://nodejs.org/en/download/archive/v26.14.0). Укажите путь к архиву и имя его каталога в первых двух строках. Выполняйте команды из корня репозитория.

```powershell
$nodeArchive = '<путь к node-v26.14.0-win-x64.zip>'
$nodeFolder = 'node-v26.14.0-win-x64' # win-arm64 для ARM64
$tools = Join-Path (Get-Location) '.local/toolchain'
Expand-Archive -LiteralPath $nodeArchive -DestinationPath $tools
$nodeBin = Join-Path $tools $nodeFolder
$env:Path = "$nodeBin;$tools\node_modules\.bin;$env:Path"
& "$nodeBin\npm.cmd" install --prefix $tools --no-save pnpm@12.25.1
node --version
pnpm.cmd --version
```

Если политика PowerShell блокирует скрипты `.ps1`, используйте `pnpm.cmd` вместо `pnpm` в командах ниже.

### macOS (zsh или другой POSIX-совместимый shell)

Скачайте `.tar.gz` для Apple Silicon (`darwin-arm64`) или Intel (`darwin-x64`) со [страницы Node.js 26.14.0](https://nodejs.org/en/download/archive/v26.14.0). Укажите путь к архиву и имя его каталога. Выполняйте команды из корня репозитория.

```sh
node_archive='<путь к node-v26.14.0-darwin-arm64.tar.gz>'
node_folder='node-v26.14.0-darwin-arm64' # darwin-x64 для Intel
tools="$PWD/.local/toolchain"
mkdir -p "$tools"
tar -xzf "$node_archive" -C "$tools"
export PATH="$tools/$node_folder/bin:$tools/node_modules/.bin:$PATH"
npm install --prefix "$tools" --no-save pnpm@12.25.1
node --version
pnpm --version
```

Настройки `PATH` действуют только в текущем терминале. В новом терминале достаточно повторить настройку `PATH` для уже распакованного окружения.

### Запуск и проверка

```text
pnpm install --frozen-lockfile
pnpm dev
```

Откройте [стартовый экран](http://127.0.0.1:5173). Он проверяет [health endpoint](http://127.0.0.1:3001/api/health) через прокси Vite. Для остановки обоих серверов нажмите `Ctrl+C`. После изменения серверного исходного кода перезапустите `pnpm dev`. Vite обновляет frontend при изменениях.

По умолчанию используется `LOG_LEVEL=info`. Для переопределения скопируйте `.env.example` в `.env` в корне проекта. Будущие API-ключи хранятся в серверном окружении. Для будущих пользовательских данных зарезервирован игнорируемый каталог `.local/data/` относительно корня checkout.

Остановите `pnpm dev` перед запуском браузерного теста. Playwright сам запускает приложение и занимает те же порты. Для установленной версии Playwright локальный запуск Chromium поддерживается на Windows 11+ и macOS 14+.

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:smoke
```

На Linux при первом запуске Chromium используйте `pnpm exec playwright install --with-deps chromium`. После сборки `pnpm --filter @infinite-worlds/server start` запускает собранный Fastify, а статическая сборка web находится в `apps/web/dist/`.

## Документация

- [Исходный утверждённый контекст](docs/PROJECT_CONTEXT.md)
- [Продуктовое видение и 55 пунктов геймдизайна](docs/VISION.md)
- [OpenAI, локальный бюджет и benchmark](docs/OPENAI_PROVIDER.md)
- [Архитектурные решения](docs/ARCHITECTURE.md)
- [Хранилище кампаний и обслуживание SQLite](docs/STORAGE.md)
- [Игровой цикл, HTTP API и тестовые кампании](docs/GAME_LOOP.md)
- [Визуальный прототип и скриншоты для ревью](docs/UI_PROTOTYPE.md)
- [Зависимости между GitHub Issues](docs/ROADMAP.md)
- [Правила разработки](AGENTS.md)
