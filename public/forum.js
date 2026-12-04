"use strict";
const $ = s => document.querySelector(s);
const state = { user: null, categories: [], category: "", page: 1, pages: 1, search: "", sort: "active", topic: null, threadPage: 1, authMode: "login" };
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const date = v => new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(v));
const isAdmin = () => !!state.user && state.user.role === "admin";
const adminChip = role => role === "admin" ? '<span class="role-chip">ADMIN</span>' : "";

async function api(url, opt = {}) {
  const r = await fetch(url, { credentials: "same-origin", ...opt, headers: { "Content-Type": "application/json", "X-Requested-With": "stance", ...(opt.headers || {}) } });
  const d = await r.json().catch(() => ({ error: "Ошибка ответа сервера." }));
  if (!r.ok) throw Error(d.error || "Ошибка запроса.");
  return d;
}
let toastTimer;
function toast(s, kind) {
  const n = $("#toast"); n.textContent = s; n.className = "toast show" + (kind ? " " + kind : "");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => n.classList.remove("show"), 2800);
}
const ok = s => toast(s, "ok"), bad = e => toast(e && e.message ? e.message : String(e), "err");

function open(id) { $("#" + id).classList.remove("hidden"); document.body.style.overflow = "hidden"; }
function close(id) {
  $("#" + id).classList.add("hidden");
  if (id === "authModal" && ["/login", "/register"].includes(location.pathname)) history.replaceState(null, "", "/");
  if (!document.querySelector(".modal:not(.hidden)")) document.body.style.overflow = "";
}

function updateUser() {
  const on = !!state.user, adm = isAdmin();
  document.body.classList.toggle("admin-mode", adm);
  $("#userBadge").classList.toggle("admin-badge", adm);
  $("#userBadge").textContent = on ? state.user.username + (adm ? " · ADMIN" : "") : "Гость";
  $("#authOpen").classList.toggle("hidden", on);
  $("#registerOpen").classList.toggle("hidden", on);
  $("#logoutBtn").classList.toggle("hidden", !on);
  $("#adminOpen").classList.toggle("hidden", !adm);
  $("#heroCreate").textContent = on ? "＋ Создать тему" : "Войти и создать тему";
}

function auth(mode) {
  state.authMode = mode;
  history.replaceState(null, "", mode === "login" ? "/login" : "/register");
  $("#authTitle").textContent = mode === "login" ? "Вход на форум" : "Регистрация";
  $("#authSubmit").textContent = mode === "login" ? "Войти" : "Создать аккаунт";
  $("#switchRegister").textContent = mode === "login" ? "Зарегистрироваться" : "Войти";
  $(".switch-auth").firstChild.textContent = mode === "login" ? "Нет аккаунта? " : "Уже зарегистрирован? ";
  $("#authError").textContent = ""; $("#authForm").reset(); open("authModal");
}

async function loadCategories() {
  const d = await api("/api/categories");
  state.categories = d.categories;
  $("#statSections").textContent = d.categories.length;
  $("#statTopics").textContent = d.categories.reduce((n, c) => n + Number(c.topics_count), 0);
  $("#statPosts").textContent = d.categories.reduce((n, c) => n + Number(c.posts_count), 0);
  $("#categoryGrid").innerHTML = d.categories.map(c => '<button class="category-card ' + (state.category === c.slug ? "selected" : "") + '" data-cat="' + esc(c.slug) + '"><div class="category-top"><span class="category-icon">' + esc(c.icon) + '</span><span class="category-count">' + c.topics_count + ' тем</span></div><h3>' + esc(c.name) + '</h3><p>' + esc(c.description) + '</p></button>').join("");
  $("#topicCategory").innerHTML = d.categories.map(c => '<option value="' + c.id + '">' + esc(c.name) + '</option>').join("");
}

function pager(page, pages, attr) {
  if (pages <= 1) return "";
  const set = new Set([1, pages]); for (let i = page - 2; i <= page + 2; i++) if (i > 1 && i < pages) set.add(i);
  const list = [...set].sort((a, b) => a - b); let html = "", prev = 0;
  for (const p of list) { if (p - prev > 1) html += '<span class="page-gap">…</span>'; html += '<button class="page-btn ' + (p === page ? "active" : "") + '" ' + attr + '="' + p + '">' + p + '</button>'; prev = p; }
  return html;
}

async function loadTopics() {
  const p = new URLSearchParams({ page: state.page, sort: state.sort });
  if (state.category) p.set("category", state.category);
  if (state.search) p.set("q", state.search);
  const d = await api("/api/topics?" + p);
  state.pages = d.pages; state.page = d.page;
  $("#topicsHeading").textContent = state.category ? (state.categories.find(c => c.slug === state.category)?.name || "Темы") : "Последние темы";
  $("#topicList").innerHTML = d.topics.length ? d.topics.map(t => '<article class="topic-row"><div><a href="#topic-' + t.id + '" class="topic-title" data-topic="' + t.id + '">' + (t.is_pinned ? '<span class="topic-label">ЗАКРЕПЛЕНО</span>' : "") + (t.is_locked ? '<span class="topic-label">ЗАКРЫТО</span>' : "") + esc(t.title) + '</a><div class="topic-meta">' + esc(t.icon) + ' ' + esc(t.category_name) + ' · ' + esc(t.author) + ' ' + adminChip(t.author_role) + ' · ' + date(t.created_at) + '</div></div><div class="topic-replies">' + t.replies + ' ответов</div><div class="topic-date">' + date(t.updated_at) + '<small>' + t.views + ' просмотров</small></div></article>').join("")
    : '<div class="loading">' + (state.search ? "Ничего не найдено." : "Тем пока нет. Создай первое обсуждение!") + '</div>';
  $("#pagination").innerHTML = pager(state.page, state.pages, "data-page");
}
async function refresh() { await Promise.all([loadCategories(), loadTopics()]); }

async function showTopic(id, page = 1) {
  try {
    const d = await api("/api/topics/" + id + "?page=" + page), t = d.topic, a = isAdmin();
    state.topic = t; state.threadPage = d.page;
    const posts = d.posts.map(p => '<div class="thread-post"><div class="thread-post-head"><span>' + esc(p.author) + ' ' + adminChip(p.role) + '</span><span>' + date(p.created_at) + (a ? ' <button class="btn btn-ghost small-action" data-delpost="' + p.id + '">Удалить</button>' : "") + '</span></div><p>' + esc(p.body) + '</p></div>').join("") || '<p class="topic-meta">Ответов пока нет.</p>';
    $("#threadContent").innerHTML = '<div class="thread-top"><div class="eyebrow">' + esc(t.icon) + ' ' + esc(t.category_name) + ' · ' + t.views + ' просмотров</div><h2>' + esc(t.title) + '</h2><div class="topic-meta">Автор: ' + esc(t.author) + ' ' + adminChip(t.author_role) + ' · ' + date(t.created_at) + '</div>'
      + (a ? '<div class="thread-actions"><button class="btn btn-ghost small-action" id="pin">' + (t.is_pinned ? "Открепить" : "Закрепить") + '</button><button class="btn btn-ghost small-action" id="lock">' + (t.is_locked ? "Открыть ответы" : "Закрыть тему") + '</button><button class="btn btn-ghost small-action danger" id="deleteTopic">Удалить тему</button></div>' : "")
      + '<div class="thread-body">' + esc(t.body) + '</div></div><div style="margin-top:20px"><div class="eyebrow">ОТВЕТЫ · ' + d.postsTotal + '</div><div id="threadPosts">' + posts + '</div><div class="pagination" id="threadPager">' + pager(d.page, d.pages, "data-tpage") + '</div></div>'
      + (state.user && (!t.is_locked || a) ? '<form class="thread-reply" id="replyForm"><label>ТВОЙ ОТВЕТ' + (t.is_locked ? " (тема закрыта — отвечает только администрация)" : "") + '</label><textarea id="replyBody" minlength="2" maxlength="3000" required placeholder="Напиши сообщение…"></textarea><button class="btn btn-red" type="submit">Отправить ответ</button><div class="form-error" id="replyError"></div></form>' : !state.user ? '<p class="topic-meta">Войди в аккаунт, чтобы отвечать.</p>' : '<p class="topic-meta">Тема закрыта администрацией.</p>');
    open("threadModal");
    $("#replyForm")?.addEventListener("submit", sendReply);
    $("#pin")?.addEventListener("click", () => moderate({ pinned: !t.is_pinned }));
    $("#lock")?.addEventListener("click", () => moderate({ locked: !t.is_locked }));
    $("#deleteTopic")?.addEventListener("click", deleteTopic);
    $("#threadPager").onclick = e => { const b = e.target.closest("[data-tpage]"); if (b) showTopic(t.id, Number(b.dataset.tpage)); };
    $("#threadPosts").querySelectorAll("[data-delpost]").forEach(b => b.addEventListener("click", () => deletePost(b.dataset.delpost)));
  } catch (e) { bad(e); }
}
async function moderate(v) { try { await api("/api/topics/" + state.topic.id + "/moderate", { method: "PATCH", body: JSON.stringify(v) }); close("threadModal"); await loadTopics(); ok("Тема обновлена."); } catch (e) { bad(e); } }
async function deleteTopic() { if (!confirm("Удалить тему и все ответы?")) return; try { await api("/api/topics/" + state.topic.id, { method: "DELETE" }); close("threadModal"); await refresh(); ok("Тема удалена."); } catch (e) { bad(e); } }
async function deletePost(id) { if (!confirm("Удалить ответ?")) return; try { await api("/api/posts/" + id, { method: "DELETE" }); await showTopic(state.topic.id, state.threadPage); await loadTopics(); ok("Ответ удалён."); } catch (e) { bad(e); } }
async function sendReply(e) {
  e.preventDefault();
  try { await api("/api/topics/" + state.topic.id + "/posts", { method: "POST", body: JSON.stringify({ body: $("#replyBody").value }) }); await showTopic(state.topic.id, 100000); await loadTopics(); ok("Ответ опубликован."); }
  catch (err) { $("#replyError").textContent = err.message; }
}

$("#authOpen").onclick = () => auth("login");
$("#registerOpen").onclick = () => auth("register");
$("#switchRegister").onclick = () => auth(state.authMode === "login" ? "register" : "login");
$("#heroCreate").onclick = () => state.user ? open("topicModal") : auth("login");
$("#authForm").onsubmit = async e => {
  e.preventDefault(); const f = new FormData(e.currentTarget);
  try {
    const d = await api(state.authMode === "login" ? "/api/login" : "/api/register", { method: "POST", body: JSON.stringify({ username: f.get("username"), password: f.get("password") }) });
    state.user = d.user; updateUser(); history.replaceState(null, "", "/"); close("authModal"); ok("Готово! Добро пожаловать на форум."); await loadTopics();
  } catch (err) { $("#authError").textContent = err.message; }
};
$("#logoutBtn").onclick = async () => { try { await api("/api/logout", { method: "POST" }); state.user = null; updateUser(); close("adminModal"); ok("Ты вышел из аккаунта."); } catch (e) { bad(e); } };
$("#topicForm").onsubmit = async e => {
  e.preventDefault(); const form = e.currentTarget, f = new FormData(form);
  try { const d = await api("/api/topics", { method: "POST", body: JSON.stringify({ categoryId: f.get("categoryId"), title: f.get("title"), body: f.get("body") }) }); close("topicModal"); form.reset(); state.category = ""; state.page = 1; await refresh(); await showTopic(d.id); ok("Тема создана!"); }
  catch (err) { $("#topicError").textContent = err.message; }
};
$("#categoryGrid").onclick = async e => { const b = e.target.closest("[data-cat]"); if (!b) return; state.category = state.category === b.dataset.cat ? "" : b.dataset.cat; state.page = 1; await loadCategories(); await loadTopics(); };
$("#topicList").onclick = e => { const b = e.target.closest("[data-topic]"); if (b) { e.preventDefault(); showTopic(b.dataset.topic); } };
$("#pagination").onclick = async e => { const b = e.target.closest("[data-page]"); if (b) { state.page = Number(b.dataset.page); await loadTopics(); $("#topicsHeading").scrollIntoView({ behavior: "smooth", block: "start" }); } };
$("#sortSelect").onchange = async e => { state.sort = e.target.value; state.page = 1; await loadTopics(); };
let timer; $("#searchInput").oninput = e => { clearTimeout(timer); timer = setTimeout(async () => { state.search = e.target.value.trim(); state.page = 1; try { await loadTopics(); } catch (err) { bad(err); } }, 300); };
$("#mobileMenu").onclick = () => document.querySelector(".header nav").classList.toggle("open");
document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => close(b.dataset.close));
document.addEventListener("keydown", e => { if (e.key === "Escape") document.querySelectorAll(".modal:not(.hidden)").forEach(m => close(m.id)); });
$("#year").textContent = new Date().getFullYear();

(async () => {
  try {
    state.user = (await api("/api/me")).user; updateUser();
    if (["/login", "/register"].includes(location.pathname)) { if (state.user) history.replaceState(null, "", "/"); else auth(location.pathname === "/register" ? "register" : "login"); }
    await refresh();
    const m = /^#topic-(\d+)$/.exec(location.hash); if (m) showTopic(m[1]);
  } catch (e) { toast("Не удалось загрузить форум. Проверь PostgreSQL на Render.", "err"); }
})();
window.addEventListener("popstate", () => { if (["/login", "/register"].includes(location.pathname)) { if (!state.user) auth(location.pathname === "/register" ? "register" : "login"); } else close("authModal"); });
