"use strict";
/* Админ-панель. Все действия дополнительно проверяются сервером (роль берётся из БД). */
const adm = { tab: "stats", usersPage: 1, usersQ: "" };

function admTabs() {
  document.querySelectorAll("[data-admtab]").forEach(b => b.classList.toggle("active", b.dataset.admtab === adm.tab));
}
async function admRender() {
  admTabs();
  const box = $("#adminBody"); box.innerHTML = '<div class="loading">Загрузка…</div>';
  try {
    if (adm.tab === "stats") await admStats(box);
    else if (adm.tab === "users") await admUsers(box);
    else await admCategories(box);
  } catch (e) { box.innerHTML = '<div class="form-error">' + esc(e.message) + '</div>'; }
}
async function admStats(box) {
  const s = (await api("/api/admin/stats")).stats;
  const cards = [["Пользователей", s.users], ["Администраторов", s.admins], ["Заблокировано", s.banned], ["Тем", s.topics], ["Ответов", s.posts], ["Разделов", s.categories], ["Просмотров", s.views], ["Закреплено", s.pinned], ["Закрыто", s.locked], ["Новых польз. / 7д", s.users_7d], ["Новых тем / 7д", s.topics_7d], ["Новых ответов / 7д", s.posts_7d]];
  box.innerHTML = '<div class="adm-grid">' + cards.map(c => '<div class="adm-stat"><strong>' + Number(c[1]).toLocaleString("ru-RU") + '</strong><span>' + esc(c[0]) + '</span></div>').join("") + '</div>';
}
async function admUsers(box) {
  const p = new URLSearchParams({ page: adm.usersPage }); if (adm.usersQ) p.set("q", adm.usersQ);
  const d = await api("/api/admin/users?" + p);
  box.innerHTML = '<label class="search adm-search">⌕ <input id="admUserSearch" type="search" placeholder="Поиск по нику…" value="' + esc(adm.usersQ) + '"></label><div class="adm-list">'
    + (d.users.map(u => {
      const self = state.user && String(u.id) === String(state.user.id);
      return '<div class="adm-row"><div><b>' + esc(u.username) + '</b> ' + adminChip(u.role) + (u.is_banned ? ' <span class="role-chip ban">БАН</span>' : "") + '<small>' + u.topics_count + ' тем · ' + u.posts_count + ' ответов · с ' + date(u.created_at) + '</small></div><div class="adm-actions">'
        + (self ? '<small>это вы</small>' : '<button class="btn btn-ghost small-action" data-role="' + u.id + '" data-to="' + (u.role === "admin" ? "user" : "admin") + '">' + (u.role === "admin" ? "Снять ADMIN" : "Сделать ADMIN") + '</button><button class="btn btn-ghost small-action ' + (u.is_banned ? "" : "danger") + '" data-ban="' + u.id + '" data-to="' + (u.is_banned ? "0" : "1") + '">' + (u.is_banned ? "Разблокировать" : "Заблокировать") + '</button>') + '</div></div>';
    }).join("") || '<div class="loading">Никого не найдено.</div>') + '</div><div class="pagination" id="admUserPager">' + pager(d.page, d.pages, "data-upage") + '</div>';
  let t; $("#admUserSearch").oninput = e => { clearTimeout(t); const v = e.target.value.trim(); t = setTimeout(() => { adm.usersQ = v; adm.usersPage = 1; admRender().then(() => { const i = $("#admUserSearch"); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }); }, 350); };
  $("#admUserPager").onclick = e => { const b = e.target.closest("[data-upage]"); if (b) { adm.usersPage = Number(b.dataset.upage); admRender(); } };
}
async function admCategories(box) {
  const cats = (await api("/api/categories")).categories;
  box.innerHTML = '<div class="adm-list">' + cats.map(c => '<div class="adm-row" data-catrow="' + c.id + '"><div class="adm-cat-edit"><input class="adm-icon" value="' + esc(c.icon) + '" maxlength="12" data-f="icon" aria-label="Иконка"><input value="' + esc(c.name) + '" maxlength="60" data-f="name" aria-label="Название"><input class="adm-desc" value="' + esc(c.description) + '" maxlength="180" data-f="description" aria-label="Описание"><input class="adm-order" type="number" min="0" max="9999" value="' + (cats.indexOf(c) + 1) * 10 + '" data-f="sortOrder" aria-label="Порядок"></div><div class="adm-actions"><small>' + c.topics_count + ' тем</small><button class="btn btn-ghost small-action" data-savecat="' + c.id + '">Сохранить</button><button class="btn btn-ghost small-action danger" data-delcat="' + c.id + '">Удалить</button></div></div>').join("") + '</div>'
    + '<form id="newCatForm" class="adm-new"><div class="eyebrow">НОВЫЙ РАЗДЕЛ</div><div class="adm-cat-edit"><input class="adm-icon" name="icon" placeholder="🎮" maxlength="12" required><input name="name" placeholder="Название" maxlength="60" required><input name="slug" placeholder="slug (a-z, 0-9, -)" maxlength="40" pattern="[a-z0-9\\-]{2,40}" required><input class="adm-desc" name="description" placeholder="Описание" maxlength="180" required></div><div class="form-error" id="newCatError"></div><button class="btn btn-red" type="submit">Создать раздел</button></form>';
  $("#newCatForm").onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    try { await api("/api/admin/categories", { method: "POST", body: JSON.stringify(Object.fromEntries(f)) }); ok("Раздел создан."); await loadCategories(); admRender(); } catch (err) { $("#newCatError").textContent = err.message; }
  };
}
$("#adminBody").addEventListener("click", async e => {
  const t = e.target.closest("button"); if (!t) return;
  try {
    if (t.dataset.role) { await api("/api/admin/users/" + t.dataset.role, { method: "PATCH", body: JSON.stringify({ role: t.dataset.to }) }); ok("Права обновлены."); admRender(); }
    else if (t.dataset.ban) { const ban = t.dataset.to === "1"; if (ban && !confirm("Заблокировать пользователя? Его сессии будут завершены.")) return; await api("/api/admin/users/" + t.dataset.ban, { method: "PATCH", body: JSON.stringify({ banned: ban }) }); ok(ban ? "Пользователь заблокирован." : "Пользователь разблокирован."); admRender(); }
    else if (t.dataset.savecat) { const row = t.closest("[data-catrow]"), body = {}; row.querySelectorAll("[data-f]").forEach(i => body[i.dataset.f] = i.dataset.f === "sortOrder" ? Number(i.value) : i.value); await api("/api/admin/categories/" + t.dataset.savecat, { method: "PATCH", body: JSON.stringify(body) }); ok("Раздел сохранён."); await loadCategories(); admRender(); }
    else if (t.dataset.delcat) { if (!confirm("Удалить раздел? Это возможно только если в нём нет тем.")) return; await api("/api/admin/categories/" + t.dataset.delcat, { method: "DELETE" }); ok("Раздел удалён."); await refresh(); admRender(); }
  } catch (err) { bad(err); }
});
document.querySelectorAll("[data-admtab]").forEach(b => b.onclick = () => { adm.tab = b.dataset.admtab; admRender(); });
$("#adminOpen").onclick = () => { if (!isAdmin()) return; adm.tab = "stats"; open("adminModal"); admRender(); };
