# STANCE ONLINE CRMP — Forum

Форум сообщества: регистрация, вход, категории, темы, ответы, поиск и инструменты администратора. Старый промо-сайт сохранён по адресу /landing.html.

## Деплой на Render
Самый простой способ — Blueprint:
1. Render → New → Blueprint.
2. Выбери репозиторий EgorMr111/stance-online-crmp и ветку main.
3. Render прочитает render.yaml и предложит создать Web Service и PostgreSQL.
4. Введи ADMIN_USERNAME (3–24 символа: латиница, цифры, _) и ADMIN_PASSWORD (не менее 10 символов).
5. Подтверди создание ресурсов и дождись Deploy.

Если создаёшь вручную: создай PostgreSQL в том же регионе; создай Web Service из этого репозитория; Build Command npm install; Start Command npm start. Добавь DATABASE_URL (Internal Database URL), SESSION_SECRET (случайная строка 32+ символа), NODE_ENV=production, ADMIN_USERNAME и ADMIN_PASSWORD.

При первом запуске таблицы и разделы создаются автоматически. Администратор создаётся из ADMIN_USERNAME/ADMIN_PASSWORD, если такого ника ещё нет.

## Функции
- Пользовательские аккаунты; пароли хешируются bcrypt.
- Разделы новостей, общения, гайдов, жалоб, идей, организаций, рынка и поддержки.
- Создание тем и ответов; поиск.
- Администратор может закреплять, закрывать и удалять темы, удалять ответы.
- PostgreSQL хранит данные между перезапусками сервиса.
- Rate limiting на вход и публикации; сессии с HttpOnly/SameSite cookies.

## Безопасность
Не публикуй DATABASE_URL, SESSION_SECRET или пароль администратора. Для локального запуска скопируй .env.example в .env, заполни значения, затем npm install и npm start.
