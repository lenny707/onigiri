# Пул агентов

Оркестратор и суб-агенты, которые работают через очередь задач в Postgres. Node.js, TypeScript, TypeORM, Fastify.

## Запуск

```bash
npm install
npm run db            # Postgres в Docker; без Docker: npm run db:local в отдельном терминале
npm run start:mock    # заглушки вместо модели, ключ не нужен
```

Интерфейс: http://127.0.0.1:3000. Таблицы создаются миграциями при старте.

С настоящими моделями агенты работают через локально установленный [Claude Code](https://code.claude.com/docs/en/setup) и его вход в аккаунт. API-ключ не нужен.

```bash
curl -fsSL https://claude.ai/install.sh | bash   # если claude ещё не установлен
claude auth login
npm start
```

Расход идёт в лимиты вашей подписки: один запуск — это до `maxSubAgents` агентов одновременно. Вход по подписке рассчитан на личное использование. Если сервером будут пользоваться другие люди, [условия](https://code.claude.com/docs/en/legal-and-compliance) требуют ключ API: поставьте в пуле `provider: "anthropic"` и задайте `ANTHROPIC_API_KEY` в `.env`.

Все проверки: `npm run check` — типы, линтер с границами модулей и тесты. Тесты поднимают собственный временный Postgres. Правила для агентов и инварианты — в [CLAUDE.md](CLAUDE.md).

## Как это работает

```mermaid
sequenceDiagram
    actor U as Пользователь
    participant Q as Postgres: очередь и сессии
    participant O as opus-1
    participant S as sonnet-1..3
    U->>Q: задача: роль orchestrator, модель Opus
    O->>Q: берёт задачу
    O->>O: решает вызвать spawn_agents
    O->>Q: сессия сохранена, статус waiting, 3 новые задачи
    Note over O: свободен для других задач
    par параллельно
        S->>Q: берут задачи своей модели
        S->>Q: пишут результаты
    end
    Note over Q: последний результат возвращает оркестратора в очередь
    O->>Q: берёт задачу, читает сессию и результаты
    O->>Q: пишет вывод в runs.output
```

Статусы задачи:

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: взял свободный агент
    running --> waiting: запустил суб-агентов
    waiting --> queued: все суб-агенты закончили
    running --> queued: временная ошибка или агент пропал
    running --> completed: готов результат
    running --> failed: неисправимая ошибка
    completed --> [*]
    failed --> [*]
```

Любую незаконченную задачу можно отменить (`cancelled`).

- **Очередь.** Таблица `tasks`: роль, модель, поручение, статус. Агент берёт задачу своей модели через `FOR UPDATE SKIP LOCKED`; о новых задачах сообщает `LISTEN/NOTIFY`, опрос раз в секунду страхует.
- **Пауза.** Сохранение сессии, создание суб-задач и перевод в `waiting` — одна транзакция. На паузе агент свободен, поэтому хватает и пула из одного агента.
- **Claude.** Каждый ход агента — отдельный запуск `claude -p` без личных настроек, хуков, MCP и доступа к файлам. Сессию на диске он не ведёт, вся история хранится в Postgres. Размышления модели между ходами не сохраняются.
- **Возобновление.** Оркестратора может продолжить любой агент его модели, в том числе после перезапуска сервера. Промпт и инструменты берутся из сохранённой сессии, а не из текущих файлов.
- **Сбои.** Сессия сохраняется после каждого хода. Если агент перестал отвечать, задача возвращается в очередь. Временные ошибки повторяются с нарастающей задержкой. Ошибка суб-агента не роняет запуск: оркестратор видит её в результатах.
- **Лимит.** Запрос больше `maxSubAgents` отклоняется целиком, и модель видит причину.

Таблицы:

```mermaid
erDiagram
    runs ||--|{ tasks : "содержит"
    tasks ||--o{ tasks : "parent_id"
    tasks ||--o| sessions : "диалог для возобновления"
    tasks |o--o| agents : "выполняет"
    runs ||--o{ logs : "операции"
    runs {
        uuid id
        text prompt
        text status
        text output "вывод оркестратора"
    }
    tasks {
        text role
        text model
        text prompt
        text status
        text result "результат агента"
    }
    sessions {
        text system
        json tools
        json messages
    }
    agents {
        text id "слот пула"
        text model
        uuid task_id
    }
```

## Настройка

`config.json`:

| Поле | Значение |
|---|---|
| `pool[]` | группы агентов: `model`, `count`, `provider`, `effort`, `fallbacks` |
| `orchestrator.maxSubAgents` | сколько суб-агентов можно запустить за одну паузу |
| `orchestrator.maxSpawnRounds` | сколько раз оркестратор может запускать группы |
| `subAgents.defaultModel` | модель суб-агента, если её не выбрал оркестратор и не задаёт роль |
| `queue.staleAfterMs` | через сколько считать замолчавшего агента погибшим |
| `queue.maxAttempts` | число попыток при временных ошибках |
| `limits` | ходов на задачу; токенов на ответ (только `anthropic`) |

`provider`: `claude-cli` — локальный claude, `anthropic` — API по ключу, `mock` — заглушка. Если claude лежит не в `PATH` и не в `~/.local/bin`, задайте `CLAUDE_BIN` в `.env`.

`fallbacks: true` действует только для `anthropic`: разрешает API передать отклонённый классификатором запрос другой модели Claude. Модели Haiku это не поддерживают, для них ставьте `false`.

Роль — файл `roles/<имя>.md`: во frontmatter `name`, `description` (по нему оркестратор выбирает роль), необязательные `model` и `tools` (`spawn_agents`, `web_search`), ниже — системный промпт. Конфиг и роли читаются при старте.

Другой провайдер — класс с методом `complete` из `src/llm/types.ts`, подключённый в `src/app.ts` и в списке `provider` в `src/config.ts`.

Несколько серверов могут работать с одной базой: задайте каждому свой `INSTANCE_ID` и `PORT`.

У сервера нет авторизации, поэтому по умолчанию он слушает только `127.0.0.1`.

## API

| Метод | Путь |
|---|---|
| `POST` | `/api/runs` — `{ "prompt": "…", "model"?: "…", "role"?: "…" }` |
| `GET` | `/api/runs/:id` — запуск, вывод и его задачи |
| `POST` | `/api/runs/:id/cancel` |
| `GET` | `/api/tasks/:id` — задача, результат и сессия |
| `GET` | `/api/state` — пул, очередь, последние запуски |
| `GET` | `/api/logs?runId=&taskId=&limit=` |
