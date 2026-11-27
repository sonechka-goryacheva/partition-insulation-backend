# partition-insulation-backend

Веб-сервис системы расчёта звукоизоляции перегородок. Ветка `partition-swagger-codegen` — версия бэкенда для лабораторной работы №6: к ней подключается фронтенд на React (репозиторий `partition-frontend`, ветка `partition-redux-thunk`).

Услуга — конструкция перегородки с толщиной в мм, индексом изоляции воздушного шума Rw, дБ, описанием, фото, видео и дополнительными характеристиками из справочника. Пользователь создаёт черновик конструкции, публикует его, ставит лайки и удаляет свои конструкции; гость только просматривает опубликованные.

## Что изменено для ЛР-6

В `src/main.ts` при создании документа Swagger задан `operationIdFactory`: operationId каждого метода совпадает с именем метода контроллера (`getPartitionSystems`, `likePartitionSystem`, `createPartitionDraft` и т. д.). Фронтенд генерирует клиент API по спецификации `http://localhost:8080/api-json` библиотекой swagger-typescript-api, и методы клиента получают те же имена по теме: `api.partitions.getPartitionSystems`, `api.partitionUsers.loginPartitionUser`.

Остальной код — из ЛР-4 (ветка `partition-auth-swagger`): авторизация через сессии в Redis, Swagger, справочник характеристик.

## Стек

| Технология | Назначение |
|---|---|
| NestJS 12, TypeScript | веб-сервис |
| TypeORM, PostgreSQL 18 | база данных |
| Redis 7 (ioredis) | сессии пользователей |
| MinIO (S3) | фото и видео конструкций |
| @nestjs/swagger | документация API |
| class-validator, class-transformer | проверка входных данных |
| bcryptjs | хеширование паролей |
| cookie-parser | кука сессии |

## Требования к окружению

Node.js 24, npm, Docker Desktop (PostgreSQL, Redis, MinIO и Adminer запускаются в контейнерах).

## Запуск

```bash
docker compose up -d   # PostgreSQL :5432, Adminer :8081, MinIO :9000 (консоль :9001), Redis :6379
npm install
npm run migrate        # только для пустой БД: схема, пользователь engineer, справочник характеристик
npm run seed:partitions  # 100000 опубликованных конструкций для пагинации и плана запроса
npm run start:dev      # http://localhost:8080/api — Swagger
```

Порт задаётся переменной `PORT` (для ЛР-6 — 8080: на этот адрес ведёт прокси фронтенда). Спецификация OpenAPI в формате JSON — `http://localhost:8080/api-json`.

Переменные `.env`:

| Переменная | Назначение |
|---|---|
| `PORT` | порт веб-сервиса (8080) |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` | подключение к PostgreSQL (база `partition_db`) |
| `DB_SYNCHRONIZE` | `false`: схема меняется только скриптом миграции |
| `DB_LOGGING` | логирование SQL-запросов TypeORM |
| `MINIO_ENDPOINT`, `MINIO_PORT`, `MINIO_USE_SSL` | адрес MinIO (`localhost`, `9000`) |
| `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | учётные данные MinIO |
| `MINIO_BUCKET` | бакет файлов конструкций (`partition-media`) |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | подключение к Redis |

Коллекция Postman со всеми методами: `postman/partition-insulation.postman_collection.json`. Активные сессии в Redis: `npm run redis:sessions`.

## Авторизация

Вход (`POST /api/partition-users/login`) создаёт сессию в Redis — ключ `partition-session:<id>` с id и логином пользователя, время жизни 1 час — и ставит куку `partitionSessionId` (httpOnly, SameSite=Lax). Выход удаляет сессию и куку. Пароли хранятся в виде хеша bcrypt.

- Чтение (список, лента, справочник) доступно гостю; если кука есть, в ответе заполняются признаки текущего пользователя.
- Методы создателя (черновик, публикация, удаление, лайк) требуют сессию, без неё — 401.

Тестовый пользователь после `npm run migrate`: логин `engineer`, пароль `engineer123`.

## Общие правила API

- Все адреса начинаются с `/api`, данные передаются в JSON (создание черновика — `multipart/form-data`).
- Системные поля (id, статус, создатель, даты) с клиента не принимаются: запрос с лишними полями отклоняется с кодом 400.
- Конструкции в статусе `removed` клиенту не передаются.
- Ответ с ошибкой содержит только HTTP-код, тело пустое.

| Код | Когда |
|---|---|
| 200 | успешный запрос |
| 201 | создан черновик или зарегистрирован пользователь |
| 400 | неверный формат запроса: лишние или системные поля, неверный тип, нет обязательного файла |
| 401 | нет сессии для метода создателя или неверный логин/пароль |
| 404 | запись не найдена или действие запрещено бизнес-правилами (чужая конструкция, повторный черновик, занятый логин) |
| 413 | файл больше 50 МБ |
| 500 | внутренняя ошибка сервера |

### Единый ответ с конструкцией

| Поле | Тип | Описание |
|---|---|---|
| `partitionSystemId` | number | идентификатор конструкции |
| `partitionName` | string | название |
| `partitionDescription` | string / null | описание |
| `partitionThicknessMm` | number / null | толщина перегородки, мм |
| `soundIndexRw` | number / null | индекс изоляции воздушного шума Rw, дБ |
| `partitionPhotoUrl` | string | временная подписанная ссылка MinIO на фото (7 дней) |
| `partitionVideoUrl` | string | временная подписанная ссылка MinIO на видео (7 дней) |
| `partitionLikesCount` | number | количество лайков |
| `partitionIsLiked` | 0 / 1 | 1, если текущий пользователь поставил лайк |
| `partitionIsMine` | 0 / 1 | 1, если создатель — текущий пользователь (признак для удаления) |
| `partitionAttributes` | массив | характеристики: `partitionAttributeId`, `partitionAttributeName`, `partitionAttributeUnit`, `partitionAttributeValue` |

## Домен конструкций: `/api/partitions`

| Метод | Адрес | operationId | Доступ | Назначение |
|---|---|---|---|---|
| GET | `/api/partitions?rwFrom=&rwTo=&page=&limit=` | `getPartitionSystems` | гость | страница опубликованных с фильтром по Rw |
| GET | `/api/partitions/attributes` | `getPartitionAttributes` | гость | справочник характеристик |
| GET | `/api/partitions/feed` | `getPartitionFeedFirst` | гость | лента: первая опубликованная |
| GET | `/api/partitions/feed/:partitionSystemId?next=true` | `getPartitionFeed` | гость | лента: конструкция по id или следующая после неё |
| GET | `/api/partitions/draft` | `getPartitionDraft` | пользователь | черновик текущего пользователя |
| POST | `/api/partitions/draft` | `createPartitionDraft` | пользователь | создание черновика с названием, фото и видео |
| PUT | `/api/partitions/draft/publish` | `publishPartitionDraft` | пользователь | публикация черновика |
| DELETE | `/api/partitions/:partitionSystemId` | `deletePartitionSystem` | пользователь | мягкое удаление своей конструкции |
| POST | `/api/partitions/:partitionSystemId/like` | `likePartitionSystem` | пользователь | лайк (1) или его отмена (0) |

### GET `/api/partitions`

Страница опубликованных конструкций, отсортированная по id. Параметры (необязательные): `rwFrom`, `rwTo` — целые числа от 0 до 100, границы включительно; `page` — номер страницы с 1 (по умолчанию 1); `limit` — размер страницы от 1 до 100 (по умолчанию 10). Фильтрация и срез страницы выполняются в БД. Ответ: `total`, `page`, `limit`, `data`.

План фильтра по Rw смотрят в `scripts/partition-rw-index.sql`. Запрос — опубликованные конструкции с `sound_index_rw = 52`, без `LIMIT`: страница с сортировкой по id читается по первичному ключу, и индекс по Rw на ней не виден. Без индекса план — `Seq Scan`, с `idx_partition_sound_rw` — `Bitmap Index Scan`. Индекс описан на сущности `partition_system`. Для снимков его снимают и создают тем же скриптом, в конце скрипт возвращает индекс на место. Наполнение: `npm run seed:partitions` добавляет 100000 конструкций.

### GET `/api/partitions/feed` и `/api/partitions/feed/:partitionSystemId`

Лента показывает по одной опубликованной конструкции: без id — первую; с id — конструкцию с этим id; с id и `?next=true` — следующую после неё, после последней — снова первую. `404`: опубликованной конструкции нет.

### POST `/api/partitions/draft`

Тело `multipart/form-data`:

| Поле | Тип | Ограничения |
|---|---|---|
| `partitionName` | текст | обязательно, до 100 символов |
| `partitionPhoto` | файл | обязательно: jpeg, png или webp, до 50 МБ |
| `partitionVideo` | файл | обязательно: mp4, webm или mov, до 50 МБ |

Файлы сохраняются в MinIO под именами `partition-photo-<uuid>.<ext>` и `partition-video-<uuid>.<ext>`, в БД записываются только имена. У пользователя не более одного черновика: повторное создание — `404`.

### PUT `/api/partitions/draft/publish`

Тело JSON:

| Поле | Тип | Ограничения |
|---|---|---|
| `partitionDescription` | string | обязательно, до 500 символов |
| `partitionThicknessMm` | integer | толщина, мм: от 1 до 1000 |
| `soundIndexRw` | integer | индекс Rw, дБ: от 0 до 100 |
| `partitionAttributes` | массив, необязательно | до 20 элементов `{ partitionAttributeId, partitionAttributeValue }` (значение до 255 символов) |

Статус `draft` → `published`, дата формирования задаётся на бэкенде. `404`: черновика нет или характеристики нет в справочнике.

### DELETE `/api/partitions/:partitionSystemId`

Мягкое удаление: статус меняется на `removed`, запись остаётся в БД. Разрешено только для своей конструкции.

### POST `/api/partitions/:partitionSystemId/like`

Тело JSON: `{ "partitionLike": 1 }` — поставить лайк, `{ "partitionLike": 0 }` — снять. Ответ — конструкция с обновлёнными `partitionLikesCount` и `partitionIsLiked`.

### PUT `/api/partitions/:partitionSystemId/orientation`

Запись углов 3D-модели. Вызывает асинхронный сервис, сессия пользователя не нужна. Тело: `partitionAsyncToken` (ключ `soundrw8`), `partitionYawDeg` (0–359), `partitionPitchDeg` (−45–45). Неверный ключ — 401. Лента с `?next=true` сама вызывает `POST http://localhost:8000/api/partition-orientation` и не ждёт расчёт: сервис присылает новые углы этим методом через 5–10 секунд.

## Домен пользователей: `/api/partition-users`

| Метод | Адрес | operationId | Назначение |
|---|---|---|---|
| POST | `/api/partition-users/register` | `registerPartitionUser` | регистрация |
| POST | `/api/partition-users/login` | `loginPartitionUser` | вход: сессия в Redis и кука `partitionSessionId` |
| POST | `/api/partition-users/logout` | `logoutPartitionUser` | выход: удаление сессии и куки |

Регистрация: `partitionUserLogin` (3–50 символов: латиница, цифры, `_`; уникален), `partitionUserName` (до 100 символов), `partitionUserPassword` (6–255 символов). Вход: `partitionUserLogin`, `partitionUserPassword`; `401` при неверном логине или пароле. Ответ регистрации и входа: `partitionUserId`, `partitionUserLogin`, `partitionUserName` (пароль не возвращается).

## Статусы конструкции

| Статус | Значение | Переход |
|---|---|---|
| `draft` | черновик, не более одного у пользователя | создаётся POST `/draft` |
| `published` | опубликована, видна в списке и ленте | из `draft` через PUT `/draft/publish` |
| `removed` | удалена, клиенту не передаётся | из `draft` или `published` через DELETE |

## Таблицы БД

Каскадное удаление запрещено: все внешние ключи `ON DELETE NO ACTION`.

| Таблица | Назначение | Основные столбцы |
|---|---|---|
| `partition_user` | пользователи | `partition_user_id`, `partition_user_login` (UNIQUE), `partition_user_name`, `partition_user_password` (хеш bcrypt) |
| `partition_system` | конструкции (услуги) | `partition_system_id`, `partition_name`, `partition_description`, `partition_acoustic_summary`, `partition_status`, `partition_photo_key`, `partition_video_key`, `partition_model_key`, `partition_yaw_deg`, `partition_pitch_deg`, `partition_thickness_mm`, `sound_index_rw`, `partition_created_at`, `partition_formed_at`, `partition_creator_id` → `partition_user` |
| `partition_like` | лайки, м-м пользователь–конструкция | `partition_user_id` → `partition_user`, `partition_system_id` → `partition_system`, UNIQUE по паре |
| `partition_attribute` | справочник характеристик | `partition_attribute_id`, `partition_attribute_name` (UNIQUE), `partition_attribute_unit` |
| `partition_attribute_value` | значения характеристик конструкций | `partition_system_id` → `partition_system`, `partition_attribute_id` → `partition_attribute`, `partition_attribute_value`, UNIQUE по паре |

Частичный уникальный индекс `uq_one_draft_per_user`: не более одного черновика на пользователя. Справочник после миграции: поверхностная масса (кг/м²), предел огнестойкости, материал обшивки, заполнение, тип каркаса.

## Хранение файлов

Фото и видео хранятся в MinIO, бакет `partition-media` создаётся при запуске приложения. Бакет закрыт: файлы доступны только по временным подписанным ссылкам, которые сервис генерирует при каждом ответе. Фронтенд получает их через свой прокси (маршрут `/partition-minio`). Для старых конструкций без файлов используются `partition-photo-default.svg` и `partition-video-default.mp4` (скрипт `scripts/upload-partition-default-media.ts`).

## Структура проекта

src/
main.ts префикс /api, cookie-parser, ValidationPipe, Swagger с operationIdFactory
app.module.ts конфигурация, TypeORM, модули доменов
common/
current-user.ts текущий пользователь из сессии (декоратор PartitionSessionUser)
partition-http-exception.filter.ts ошибки без тела
entities/ модели TypeORM (5 таблиц)
modules/
partition-systems/ домен конструкций: controllers, services (в т. ч. MinIO), repositories, dto
partition-users/ домен пользователей: controllers, services, guards сессии, repositories, dto
partition-sessions/ сессии в Redis
scripts/
migrate.ts схема, пользователь engineer, справочник характеристик
upload-partition-default-media.ts файлы по умолчанию в MinIO
partition-sessions.lua вывод активных сессий Redis
postman/ коллекция запросов

