const B = "http://localhost:3111";
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m); };
function client() {
  let cookie = "";
  return async (method, url, body, extra = {}) => {
    const h = { "Content-Type": "application/json", "X-Requested-With": "stance", ...(cookie ? { Cookie: cookie } : {}), ...extra };
    const r = await fetch(B + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
    const sc = r.headers.getSetCookie?.() || []; for (const c of sc) { const kv = c.split(";")[0]; if (kv.endsWith("=") || /Expires=Thu, 01 Jan 1970/.test(c)) cookie = ""; else cookie = kv; }
    let d = null; try { d = await r.json(); } catch {} return { s: r.status, d };
  };
}
(async () => {
  const sfx = Date.now().toString(36).slice(-6);
  const anon = client(), u = client(), u2 = client(), a = client();
  // регистрация/вход
  let r = await u("POST", "/api/register", { username: "user_" + sfx, password: "password123" }); ok(r.s === 201 && r.d.user.role === "user", "регистрация обычного пользователя → role=user");
  r = await u("GET", "/api/me"); ok(r.d.user?.username === "user_" + sfx, "сессия сохраняется (/api/me)");
  r = await u2("POST", "/api/register", { username: "user_" + sfx, password: "password123" }); ok(r.s === 409, "дубликат ника → 409");
  r = await u2("POST", "/api/register", { username: "ab", password: "password123" }); ok(r.s === 400, "короткий ник → 400");
  r = await u2("POST", "/api/register", { username: "okname" + sfx, password: "short" }); ok(r.s === 400, "короткий пароль → 400");
  r = await u2("POST", "/api/register", { username: "okn_" + sfx, password: "я".repeat(40) }); ok(r.s === 400, "пароль >72 байт → 400");
  r = await u2("POST", "/api/register", { username: "user2_" + sfx, password: "password123" }); ok(r.s === 201, "второй пользователь");
  r = await u("POST", "/api/logout"); ok(r.s === 200, "выход");
  r = await u("GET", "/api/me"); ok(r.d.user === null, "после выхода /api/me = null");
  r = await u("POST", "/api/login", { username: "USER_" + sfx, password: "password123" }); ok(r.s === 200, "вход (регистронезависимый ник)");
  r = await anon("POST", "/api/login", { username: "user_" + sfx, password: "wrong-pass" }); ok(r.s === 401, "неверный пароль → 401");
  // CSRF
  r = await u("POST", "/api/topics", { categoryId: 2, title: "csrf test title", body: "csrf body text long" }, { "X-Requested-With": "" }); ok(r.s === 403, "CSRF: нет заголовка → 403");
  r = await u("POST", "/api/topics", { categoryId: 2, title: "csrf test title", body: "csrf body text long" }, { Origin: "https://evil.example" }); ok(r.s === 403, "CSRF: чужой Origin → 403");
  // темы
  const cats = (await anon("GET", "/api/categories")).d.categories; ok(cats.length >= 8, "категории загружаются (" + cats.length + ")");
  const xss = "<img src=x onerror=alert(1)>";
  r = await u("POST", "/api/topics", { categoryId: cats[1].id, title: "Тест XSS " + xss, body: "Текст темы " + xss + " готово" }); ok(r.s === 201, "создание темы"); const tid = r.d.id;
  r = await anon("POST", "/api/topics", { categoryId: cats[1].id, title: "anon topic", body: "anon body text" }); ok(r.s === 401, "гость не может создавать темы");
  r = await u("POST", "/api/topics", { categoryId: "1; DROP TABLE topics", title: "sqli title", body: "sqli body text!!" }); ok(r.s === 400, "SQLi в categoryId → 400");
  r = await u("POST", "/api/topics/" + tid + "/posts", { body: "первый ответ" }); ok(r.s === 201, "ответ в тему"); const pid = r.d.id;
  r = await anon("GET", "/api/topics/" + tid); const v1 = r.d.topic.views; await anon("GET", "/api/topics/" + tid); r = await anon("GET", "/api/topics/" + tid);
  ok(r.d.topic.views === v1, "просмотры не накручиваются повторными запросами (" + v1 + ")");
  r = await anon("GET", "/api/topics/abc"); ok(r.s === 400, "некорректный id темы → 400");
  r = await anon("GET", "/api/topics/999999999"); ok(r.s === 404, "несуществующая тема → 404");
  // поиск/сортировка/SQLi
  r = await anon("GET", "/api/topics?q=" + encodeURIComponent("' OR 1=1 --")); ok(r.s === 200 && r.d.total === 0, "SQLi в поиске безопасен");
  r = await anon("GET", "/api/topics?q=" + encodeURIComponent("%")); ok(r.s === 200 && r.d.total === 0, "символ % в поиске экранируется (не матчит всё)");
  r = await anon("GET", "/api/topics?q=" + encodeURIComponent("Тест XSS")); ok(r.d.total >= 1, "поиск находит тему");
  r = await anon("GET", "/api/topics?sort=popular;DROP"); ok(r.s === 200, "неизвестная сортировка игнорируется");
  for (const s of ["active", "new", "popular", "replies"]) { r = await anon("GET", "/api/topics?sort=" + s); if (r.s !== 200) ok(false, "sort=" + s); } ok(true, "все режимы сортировки отвечают 200");
  r = await anon("GET", "/api/topics?category=" + cats[1].slug); ok(r.d.topics.every(t => t.category_slug === cats[1].slug), "фильтр по категории");
  // права обычного пользователя
  for (const [m, url, b] of [["PATCH", "/api/topics/" + tid + "/moderate", { pinned: true }], ["DELETE", "/api/topics/" + tid], ["DELETE", "/api/posts/" + pid], ["GET", "/api/admin/stats"], ["GET", "/api/admin/users"], ["PATCH", "/api/admin/users/1", { role: "admin" }], ["POST", "/api/admin/categories", { slug: "x1", name: "xx", description: "xxx", icon: "x" }]]) {
    r = await u(m, url, b); ok(r.s === 403, "обычный пользователь: " + m + " " + url.split("/").slice(0, 4).join("/") + " → 403");
  }
  r = await anon("GET", "/api/admin/stats"); ok(r.s === 403, "гость: /api/admin/stats → 403");
  // админ
  r = await a("POST", "/api/login", { username: "testadmin", password: "LocalTestPass123" }); ok(r.s === 200 && r.d.user.role === "admin", "вход администратора из ENV → role=admin");
  r = await a("POST", "/api/login", { username: "testadmin", password: "bad" }); 
  r = await a("GET", "/api/admin/stats"); ok(r.s === 200 && r.d.stats.users >= 3 && r.d.stats.topics >= 1, "статистика форума: " + JSON.stringify(r.d?.stats));
  r = await a("PATCH", "/api/topics/" + tid + "/moderate", { pinned: true, locked: true }); ok(r.s === 200 && r.d.topic.is_pinned && r.d.topic.is_locked, "закрепить + закрыть тему");
  r = await u("POST", "/api/topics/" + tid + "/posts", { body: "ответ в закрытую" }); ok(r.s === 403, "обычный пользователь не пишет в закрытую тему");
  r = await a("POST", "/api/topics/" + tid + "/posts", { body: "ответ админа в закрытую" }); ok(r.s === 201, "админ пишет в закрытую тему");
  r = await anon("GET", "/api/topics/" + tid); ok(r.d.posts.some(p => p.role === "admin"), "в ответах приходит role=admin (для отметки ADMIN)"); ok(r.d.topic.author_role === "user", "author_role темы");
  r = await a("PATCH", "/api/topics/" + tid + "/moderate", { pinned: false, locked: false }); ok(r.d.topic.is_pinned === false && r.d.topic.is_locked === false, "открепить + открыть");
  r = await a("GET", "/api/admin/users?q=user"); ok(r.s === 200 && r.d.users.length >= 2, "список пользователей/поиск");
  const target = r.d.users.find(x => x.username === "user_" + sfx), target2 = r.d.users.find(x => x.username === "user2_" + sfx);
  const me = (await a("GET", "/api/me")).d.user;
  r = await a("PATCH", "/api/admin/users/" + me.id, { role: "user" }); ok(r.s === 400, "админ не может понизить сам себя");
  r = await a("PATCH", "/api/admin/users/" + target2.id, { role: "root" }); ok(r.s === 400, "недопустимая роль отклоняется");
  r = await a("PATCH", "/api/admin/users/" + target2.id, { role: "admin" }); ok(r.s === 200 && r.d.user.role === "admin", "выдача прав admin");
  r = await u2("GET", "/api/me"); r = await u2("POST", "/api/login", { username: "user2_" + sfx, password: "password123" }); r = await u2("GET", "/api/admin/stats"); ok(r.s === 200, "новый admin получает доступ сразу");
  r = await a("PATCH", "/api/admin/users/" + target2.id, { role: "user" }); r = await u2("GET", "/api/admin/stats"); ok(r.s === 403, "после снятия роли доступ закрывается сразу (роль берётся из БД, не из cookie)");
  r = await a("PATCH", "/api/admin/users/" + target.id, { banned: true }); ok(r.s === 200 && r.d.user.is_banned, "блокировка пользователя");
  r = await u("GET", "/api/me"); ok(r.d.user === null, "сессия заблокированного немедленно недействительна");
  r = await u("POST", "/api/login", { username: "user_" + sfx, password: "password123" }); ok(r.s === 403, "заблокированный не может войти");
  r = await a("PATCH", "/api/admin/users/" + target.id, { banned: false }); ok(r.s === 200, "разблокировка");
  r = await u("POST", "/api/login", { username: "user_" + sfx, password: "password123" }); ok(r.s === 200, "разблокированный входит");
  // разделы
  r = await a("POST", "/api/admin/categories", { slug: "t" + sfx, name: "Тестовый раздел", description: "Описание раздела", icon: "🧪" }); ok(r.s === 201, "создание раздела"); const cid = r.d.id;
  r = await a("POST", "/api/admin/categories", { slug: "t" + sfx, name: "Тестовый раздел", description: "Описание раздела", icon: "🧪" }); ok(r.s === 409, "дубликат slug → 409");
  r = await a("POST", "/api/admin/categories", { slug: "BAD SLUG!", name: "Тест", description: "Описание", icon: "x" }); ok(r.s === 400, "плохой slug → 400");
  r = await a("PATCH", "/api/admin/categories/" + cid, { name: "Переименован", sortOrder: 50 }); ok(r.s === 200, "редактирование раздела");
  r = await u("POST", "/api/topics", { categoryId: cid, title: "тема в новом разделе", body: "содержимое темы в разделе" }); const t2 = r.d.id;
  r = await a("DELETE", "/api/admin/categories/" + cid); ok(r.s === 409, "нельзя удалить раздел с темами");
  r = await a("DELETE", "/api/topics/" + t2); ok(r.s === 200, "удаление темы админом");
  r = await a("DELETE", "/api/admin/categories/" + cid); ok(r.s === 200, "удаление пустого раздела");
  r = await a("DELETE", "/api/posts/" + pid); ok(r.s === 200, "удаление сообщения админом");
  r = await a("DELETE", "/api/topics/" + tid); ok(r.s === 200, "удаление темы со всеми ответами");
  // прочее
  const rr = await fetch(B + "/api/topics", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "stance" }, body: "{bad json" }); ok(rr.status === 400, "битый JSON → 400 (не 500)");
  r = await anon("GET", "/api/nonexistent"); ok(r.s === 404, "неизвестный /api → JSON 404");
  const h = await fetch(B + "/"); const hh = h.headers; ok(hh.get("content-security-policy") && hh.get("x-content-type-options") === "nosniff" && !hh.get("x-powered-by"), "заголовки безопасности (CSP, nosniff, без x-powered-by)");
  const cj = await fetch(B + "/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "stance" }, body: JSON.stringify({ username: "testadmin", password: "LocalTestPass123" }) }); const ck = cj.headers.getSetCookie().join(";"); ok(/HttpOnly/i.test(ck) && /SameSite=Lax/i.test(ck), "cookie: HttpOnly + SameSite=Lax (Secure включается при NODE_ENV=production)");
  // rate limit входа (последним)
  let last; const brute = client(); for (let i = 0; i < 14; i++) last = await brute("POST", "/api/login", { username: "nobody" + i, password: "badbadbad" }); ok(last.s === 429, "ограничение частоты входа → 429");
  console.log(`\nИТОГО: ${pass} PASS, ${fail} FAIL`); process.exit(fail ? 1 : 0);
})();
