# Листи Stage Base

У Production відкрийте **Authentication → URL Configuration** і встановіть **Site URL** `https://romakopeiko-cmyk.github.io/stage-base/`. Додайте ту саму адресу до **Redirect URLs** і збережіть інші чинні записи. Supabase використовує Site URL, якщо адреса з параметра перенаправлення відсутня в списку. Неправильне перенаправлення у вже надісланому листі потребує нового листа.

[URL Configuration у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/url-configuration)

## Шаблони

На сторінці [Email Templates у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/templates) задайте тему і вставте відповідний HTML.

| Шаблон | Тема | Файл |
| --- | --- | --- |
| Invite user | Запрошення до Stage Base | [invite.html](../supabase/templates/invite.html) |
| Reset password | Відновлення пароля Stage Base | [recovery.html](../supabase/templates/recovery.html) |

Якщо Dashboard вимагає власного SMTP, використайте сервер компанії або окремо погодженого постачальника. На сторінці [SMTP Settings у Production](https://supabase.com/dashboard/project/xyjbhmoeczfzxplfvjtu/auth/smtp) увімкніть **Enable custom SMTP** та введіть **Sender email**, **Sender name** (Stage Base by Stage Show Company), **Host**, **Port**, **Username** і **Password** із параметрів постачальника. Використовуйте підтверджену адресу відправника. Секрет SMTP зберігається лише в налаштуваннях Supabase. Вимкніть переписування посилань поштовим провайдером, щоб одноразові посилання Supabase доходили без змін.

Стандартний SMTP Supabase обмежує доставку адресами учасників команди проєкту. Власний SMTP дає змогу надсилати запрошення працівникам поза командою Supabase. Спочатку перевірте перенаправлення на чинному способі надсилання. Після налаштування SMTP перевірте обидва шаблони на контрольній адресі, яку ви маєте право використовувати.

[Налаштування SMTP Supabase](https://supabase.com/docs/guides/auth/auth-smtp)

## Порядок публікації 2.2.5

1. Перевірити Site URL і дозволену точну адресу Production.
2. Застосувати міграцію повторного надсилання за погодженням релізу. Розгорнути нову ревізію Edge Function `stage-v1-invite`.
3. Опублікувати вебзбірку та перевірити запрошення, повторне надсилання, встановлення пароля і відновлення на контрольному працівнику. Переконатися, що раніше видані обмеження шоу й складів дотримуються.
