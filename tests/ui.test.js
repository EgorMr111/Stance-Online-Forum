const { JSDOM } = require("jsdom");
const B = "http://localhost:3111"; let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (fn()) return true; } catch {} await wait(50); } return false; }
async function load(path = "/") {
  let cookie = "";
  const dom = await JSDOM.fromURL(B + path, { runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, beforeParse(w) {
    w.fetch = async (u, o = {}) => { const r = await fetch(new URL(u, B), { ...o, headers: { ...(o.headers || {}), ...(cookie ? { Cookie: cookie } : {}) } }); for (const c of r.headers.getSetCookie()) cookie = c.split(";")[0]; return r; };
    w.confirm = () => true; w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = () => {};
  } });
  dom.cookie = () => cookie; return dom;
}
async function apiAs(user, pass) { let ck = ""; const q = async (m, u, b) => { const r = await fetch(B + u, { method: m, headers: { "Content-Type": "application/json", "X-Requested-With": "stance", ...(ck ? { Cookie: ck } : {}) }, body: b ? JSON.stringify(b) : undefined }); for (const c of r.headers.getSetCookie()) ck = c.split(";")[0]; return { s: r.status, d: await r.json().catch(() => null) }; }; await q("POST", "/api/login", { username: user, password: pass }); return q; }
(async () => {
  const sfx = Date.now().toString(36).slice(-5);
  const a = await apiAs("testadmin", "LocalTestPass123");
  const xss = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
  const cats = (await (await fetch(B + "/api/categories")).json()).categories;
  let r = await a("POST", "/api/topics", { categoryId: cats[0].id, title: "XSS " + xss, body: "Тело " + xss + " конец" }); const tid = r.d.id;
  await a("POST", "/api/topics/" + tid + "/posts", { body: "Ответ админа " + xss });
  // --- гость
  let d = await load("/"); const w = d.window, doc = w.document;
  ok(await until(() => doc.querySelectorAll(".category-card").length >= 8), "UI: категории отрисованы");
  ok(await until(() => doc.querySelectorAll(".topic-row").length >= 1), "UI: список тем отрисован");
  ok(doc.querySelector("#adminOpen").classList.contains("hidden"), "UI: гость не видит кнопку админ-панели");
  ok(doc.querySelector("#sortSelect") && doc.querySelector("#sortSelect").options.length === 4, "UI: сортировка присутствует");
  doc.querySelector(".topic-title[data-topic='" + tid + "']")?.click(); 
  ok(await until(() => doc.querySelector("#threadContent h2")), "UI: страница обсуждения открывается");
  ok(!doc.querySelector("#threadContent img") && !doc.querySelector("#threadContent script") && !w.__pwned, "XSS: HTML в теме/ответах не исполняется (экранируется)");
  ok(doc.querySelector("#threadContent h2").textContent.includes("<img"), "XSS: заголовок показан как текст");
  ok(doc.querySelectorAll("#threadContent .role-chip").length >= 1, "UI: отметка ADMIN у автора-админа в ответах");
  ok(!doc.querySelector("#pin") && !doc.querySelector("[data-delpost]"), "UI: гость не видит кнопки модерации");
  doc.querySelector("#sortSelect").value = "popular"; doc.querySelector("#sortSelect").dispatchEvent(new w.Event("change")); await wait(400);
  ok(doc.querySelectorAll(".topic-row").length >= 1, "UI: смена сортировки работает");
  // --- вход админа через форму
  doc.querySelector("#authOpen").click();
  const f = doc.querySelector("#authForm"); f.elements.namedItem("username").value = "TestAdmin"; f.elements.namedItem("password").value = "LocalTestPass123"; f.dispatchEvent(new w.Event("submit", { cancelable: true }));
  ok(await until(() => doc.querySelector("#userBadge").textContent.includes("ADMIN")), "UI: вход админа через форму, бейдж ADMIN в шапке");
  ok(!doc.querySelector("#adminOpen").classList.contains("hidden"), "UI: админ видит кнопку «Админ-панель»");
  doc.querySelector("#adminOpen").click();
  ok(await until(() => doc.querySelectorAll(".adm-stat").length === 12), "UI: админ-панель → статистика (12 карточек)");
  doc.querySelector("[data-admtab=users]").click();
  ok(await until(() => doc.querySelectorAll(".adm-row").length >= 1), "UI: вкладка «Пользователи»");
  ok(doc.querySelector(".adm-row .role-chip") !== null, "UI: ADMIN-чип в списке пользователей");
  doc.querySelector("[data-admtab=cats]").click();
  ok(await until(() => doc.querySelectorAll("[data-catrow]").length >= 8 && doc.querySelector("#newCatForm")), "UI: вкладка «Разделы» с формой создания");
  const nf = doc.querySelector("#newCatForm"); const E = n => nf.elements.namedItem(n); E("icon").value = "🧪"; E("name").value = "UI Test " + sfx; E("slug").value = "ui-" + sfx; E("description").value = "Создан UI-тестом"; nf.dispatchEvent(new w.Event("submit", { cancelable: true }));
  ok(await until(() => [...doc.querySelectorAll("[data-catrow] [data-f=name]")].some(i => i.value === "UI Test " + sfx)), "UI: раздел создан через панель");
  const row = [...doc.querySelectorAll("[data-catrow]")].find(x => x.querySelector("[data-f=name]").value === "UI Test " + sfx); row.querySelector("[data-delcat]").click();
  ok(await until(() => ![...doc.querySelectorAll("[data-catrow] [data-f=name]")].some(i => i.value === "UI Test " + sfx)), "UI: раздел удалён через панель");
  doc.querySelector("#adminModal .modal-close").click();
  doc.querySelector(".topic-title[data-topic='" + tid + "']")?.click();
  ok(await until(() => doc.querySelector("#pin")), "UI: у админа в теме есть кнопки Закрепить/Закрыть/Удалить");
  doc.querySelector("#pin").click(); ok(await until(() => [...doc.querySelectorAll(".topic-label")].some(x => x.textContent === "ЗАКРЕПЛЕНО")), "UI: закрепление темы отражается в списке");
  doc.querySelector(".topic-title[data-topic='" + tid + "']")?.click(); await until(() => doc.querySelector("#deleteTopic"));
  doc.querySelector("#deleteTopic").click(); ok(await until(() => !doc.querySelector(".topic-title[data-topic='" + tid + "']")), "UI: удаление темы админом");
  // --- обычный пользователь
  d = await load("/"); const w2 = d.window, doc2 = w2.document; await until(() => doc2.querySelector(".category-card"));
  doc2.querySelector("#registerOpen").click(); const f2 = doc2.querySelector("#authForm"); f2.elements.namedItem("username").value = "ui_" + sfx; f2.elements.namedItem("password").value = "password123"; f2.dispatchEvent(new w2.Event("submit", { cancelable: true }));
  ok(await until(() => doc2.querySelector("#userBadge").textContent === "ui_" + sfx), "UI: регистрация через форму");
  ok(doc2.querySelector("#adminOpen").classList.contains("hidden") && !doc2.querySelector("#userBadge").classList.contains("admin-badge"), "UI: у обычного пользователя нет админ-интерфейса");
  doc2.querySelector("#heroCreate").click(); const tf = doc2.querySelector("#topicForm"); tf.elements.namedItem("categoryId").value = cats[1].id; tf.elements.namedItem("title").value = "Тема из UI " + sfx; tf.elements.namedItem("body").value = "Содержимое темы из UI-теста"; tf.dispatchEvent(new w2.Event("submit", { cancelable: true }));
  ok(await until(() => doc2.querySelector("#threadContent h2")?.textContent.includes("Тема из UI")), "UI: создание темы пользователем");
  const rb = await until(() => doc2.querySelector("#replyBody")); doc2.querySelector("#replyBody").value = "Мой ответ из UI"; doc2.querySelector("#replyForm").dispatchEvent(new w2.Event("submit", { cancelable: true }));
  ok(await until(() => doc2.querySelector("#threadPosts")?.textContent.includes("Мой ответ из UI")), "UI: ответ в теме");
  ok(!doc2.querySelector("[data-delpost]"), "UI: обычный пользователь не видит «Удалить»");
  // очистка тестовых данных
  const tl = (await (await fetch(B + "/api/topics?q=" + encodeURIComponent("Тема из UI " + sfx))).json()).topics; for (const t of tl) await a("DELETE", "/api/topics/" + t.id);
  console.log(`\nИТОГО UI: ${pass} PASS, ${fail} FAIL`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
