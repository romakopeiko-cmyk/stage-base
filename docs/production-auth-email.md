# Листи Stage Base

У Production відкрийте **Authentication → URL Configuration** і встановіть **Site URL** `https://romakopeiko-cmyk.github.io/stage-base/`. Додайте ту саму адресу до **Redirect URLs** і збережіть інші чинні записи. Supabase використовує Site URL, якщо адреса з параметра перенаправлення відсутня в списку. Неправильне перенаправлення у вже надісланому листі потребує нового листа.

[URL Configuration у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/url-configuration)

## Шаблони

На сторінці [Email Templates у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/templates) задайте тему і вставте відповідний HTML.

| Шаблон | Тема | Файл |
| --- | --- | --- |
| Invite user | Запрошення до Stage Base | [invite.html](../supabase/templates/invite.html) |
| Reset password | Відновлення пароля Stage Base | [recovery.html](../supabase/templates/recovery.html) |
| Change email address | Підтвердження електронної пошти Stage Base | [email_change.html](../supabase/templates/email_change.html) |

Якщо Dashboard вимагає власного SMTP, використайте сервер компанії або окремо погодженого постачальника. На сторінці [SMTP Settings у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/smtp) увімкніть **Enable custom SMTP** та введіть **Sender email**, **Sender name** (Stage Base by Stage Show Company), **Host**, **Port**, **Username** і **Password** із параметрів постачальника. Використовуйте підтверджену адресу відправника. Секрет SMTP зберігається лише в налаштуваннях Supabase. Вимкніть переписування посилань поштовим провайдером, щоб одноразові посилання Supabase доходили без змін.

Стандартний SMTP Supabase обмежує доставку адресами учасників команди проєкту. Власний SMTP дає змогу надсилати запрошення працівникам поза командою Supabase. Спочатку перевірте перенаправлення на чинному способі надсилання. Після налаштування SMTP перевірте обидва шаблони на контрольній адресі, яку ви маєте право використовувати.

[Налаштування SMTP Supabase](https://supabase.com/docs/guides/auth/auth-smtp)

## Спільне налаштування після приймання профілю

1. Власник відкриває SMTP Settings Production і перевіряє, чи вже є корпоративний SMTP. Якщо потрібен новий постачальник, погодьте його окремо. Підготуйте підтверджену адресу відправника та дані підключення постачальника. Налаштуйте перевірку домену за його інструкцією, зокрема SPF/DKIM, де це вимагається.
2. Власник вводить SMTP Host, Port, Username і Password безпосередньо в Dashboard. Як Sender email задайте підтверджену адресу, як Sender name — `Stage Base by Stage Show Company`. Використайте порт і спосіб шифрування, вказані постачальником. Вимкніть заміну посилань у транзакційних листах.
3. Спільно перевірте URL Configuration Production та збережіть три шаблони за таблицею вище. Перевірте **Secure email change**, щоб зміна адреси вимагала підтверджень на старій і новій пошті. Секрети вводить власник у Dashboard.
4. Надішліть контрольне запрошення на погоджену адресу, відновіть пароль та перевірте зміну адреси на цих контрольних даних. Під час приймання звірте відправника, тему, логотип, доставку й післяклікове повернення до чинної адреси Stage Base.

## Приймання листів

1. У **Authentication → Providers → Email** залиште ввімкненим **Secure email change**. За цієї конфігурації адреса змінюється після підтвердження зі старої й нової пошти.
2. У **Email Templates** збережіть тему та HTML для кожного з трьох сценаріїв. Перевірте, що HTML містить змінну `{{ .ConfirmationURL }}` у кнопці дії.
3. З тестового акаунта отримайте запрошення, відновіть пароль та змініть пошту. Для зміни адреси відкрийте обидва листи й перевірте нову адресу в профілі. Для запрошення на реальну адресу працівника потрібна доставка поза переліком учасників проєкту Supabase.
4. У кожному листі звірте відправника, тему, логотип, український текст і адресу повернення до Production.

[Налаштування Email Provider у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/providers)

## Повторне автоматичне тестування

Використайте ізольований PostgreSQL зі схемою Production та міграцією `stage_profile_access_2211`, GoTrue 2.177 і PostgREST 13.0.7. Сумісний локальний шлюз `tools/fixtures/profile-local-gateway.cjs` проксіює справжні автентифікацію й REST, виконує чинний обробник запрошень та приймає SMTP-листи в пам’ять. Він є лише тестовим інструментом, із прив’язкою до loopback.

- GoTrue слухає `127.0.0.1:19183`, PostgREST — `127.0.0.1:19184`. Обидва використовують синтетичний JWT-ключ з префіксом `local-synthetic-`. Встановіть для GoTrue Site URL `http://127.0.0.1:19180/`, зовнішній URL `http://127.0.0.1:19180/auth/v1`, SMTP `127.0.0.1:19181`. Для трьох шаблонів використайте URL виду `http://127.0.0.1:19180/supabase/templates/invite.html` та шлях перевірки `/auth/v1/verify`.
- Запустіть шлюз через Node.js 24 зі змінними `STAGE_LOCAL_AUTH_KEY` та `STAGE_LOCAL_SUPABASE_JS`. Остання вказує на браузерний UMD Supabase JS 2.49.4 із `index.html`.
- Запустіть `psql -f tools/test-profile-access-2211.sql` і `node tools/test-profile-live.cjs`. Для браузерного тесту задайте `STAGE_LOCAL_AUTH_KEY`, `PGHOST=127.0.0.1`, `PGPORT` і `PGDATABASE` (назва одноразової БД починається зі `stage_`). Можна задати `STAGE_LOCAL_PSQL` і `STAGE_PROFILE_SCREENSHOTS`.

Локальний тест підтверджує формування й доставку оформлених листів через GoTrue в контрольний SMTP. Фактичну конфігурацію пошти в Production перевіряють окремим надсиланням після налаштування в Dashboard.
