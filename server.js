"use strict";
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");

const production = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT || 3000);
const app = express();

if (!process.env.DATABASE_URL || !process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  console.error("Set DATABASE_URL and SESSION_SECRET (32+ characters).");
  process.exit(1);
}

// Подключение к БД НЕ менялось: DATABASE_URL, схема stance_forum и SSL-режим — как были.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: production ? { rejectUnauthorized: false } : false,
  options: "-c search_path=stance_forum",
  max: 10
});

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: "32kb" }));
app.use(session({
  store: new PgSession({ pool, tableName: "user_sessions", createTableIfMissing: true }),
  name: "stance.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, secure: production, sameSite: "lax", maxAge: 1209600000 }
}));

/* ---------- helpers ---------- */
const clean = (v, n) => typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim().slice(0, n) : "";
const toId = v => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const userView = u => ({ id: u.id, username: u.username, role: u.role, createdAt: u.created_at });
const DUMMY_HASH = bcrypt.hashSync("stance-dummy-password", 12); // выравнивает время ответа для несуществующих ников

const authLimit = rateLimit({ windowMs: 900000, limit: 12, skipSuccessfulRequests: true, message: { error: "Слишком много попыток. Попробуйте позже." } });
const registerLimit = rateLimit({ windowMs: 3600000, limit: 10, message: { error: "Слишком много регистраций с вашего адреса. Попробуйте позже." } });
const postLimit = rateLimit({ windowMs: 60000, limit: 8, message: { error: "Слишком часто. Подождите минуту." } });
const apiLimit = rateLimit({ windowMs: 60000, limit: 240, message: { error: "Слишком много запросов. Подождите немного." } });
const adminLimit = rateLimit({ windowMs: 60000, limit: 120, message: { error: "Слишком много запросов к админ-панели." } });

/* ---------- CSRF: Origin + обязательный нестандартный заголовок ---------- */
app.use("/api", apiLimit, (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (origin) {
    try { if (new URL(origin).host !== req.get("host")) return res.status(403).json({ error: "Запрос отклонён (origin)." }); }
    catch { return res.status(403).json({ error: "Запрос отклонён (origin)." }); }
  }
  if (req.get("x-requested-with") !== "stance") return res.status(403).json({ error: "Запрос отклонён (CSRF)." });
  next();
});

/* ---------- актуальный пользователь берётся из БД, а не из cookie-сессии ---------- */
app.use("/api", async (req, res, next) => {
  try {
    const sid = req.session.user && req.session.user.id;
    if (!sid) return next();
    const r = await pool.query("SELECT id,username,role,is_banned,created_at FROM users WHERE id=$1", [sid]);
    if (!r.rowCount || r.rows[0].is_banned) { delete req.session.user; return next(); }
    req.user = r.rows[0];
    next();
  } catch (e) { next(e); }
});

const auth = (req, res, next) => req.user ? next() : res.status(401).json({ error: "Войдите в аккаунт, чтобы продолжить." });
const admin = (req, res, next) => req.user && req.user.role === "admin" ? next() : res.status(403).json({ error: "Недостаточно прав." });

/* ---------- инициализация БД: только безопасные, аддитивные миграции ---------- */
async function init() {
  await pool.query("CREATE SCHEMA IF NOT EXISTS stance_forum");
  await pool.query("CREATE TABLE IF NOT EXISTS users(id BIGSERIAL PRIMARY KEY,username VARCHAR(24) NOT NULL,username_key VARCHAR(24) UNIQUE NOT NULL,password_hash TEXT NOT NULL,role VARCHAR(12) NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS categories(id BIGSERIAL PRIMARY KEY,slug VARCHAR(40) UNIQUE NOT NULL,name VARCHAR(60) NOT NULL,description VARCHAR(180) NOT NULL,icon VARCHAR(12) NOT NULL,sort_order INTEGER NOT NULL)");
  await pool.query("CREATE TABLE IF NOT EXISTS topics(id BIGSERIAL PRIMARY KEY,category_id BIGINT NOT NULL REFERENCES categories(id),author_id BIGINT NOT NULL REFERENCES users(id),title VARCHAR(100) NOT NULL,body TEXT NOT NULL,is_pinned BOOLEAN NOT NULL DEFAULT FALSE,is_locked BOOLEAN NOT NULL DEFAULT FALSE,views INTEGER NOT NULL DEFAULT 0,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE TABLE IF NOT EXISTS posts(id BIGSERIAL PRIMARY KEY,topic_id BIGINT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,author_id BIGINT NOT NULL REFERENCES users(id),body TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
  await pool.query("CREATE INDEX IF NOT EXISTS topics_category_updated_idx ON topics(category_id,updated_at DESC)");
  await pool.query("CREATE INDEX IF NOT EXISTS posts_topic_created_idx ON posts(topic_id,created_at ASC)");
  // Новая колонка для блокировки пользователей (данные не затрагиваются).
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE");

  // Стартовые разделы создаются только в пустой таблице — удалённые админом разделы не «воскресают».
  const cnt = await pool.query("SELECT COUNT(*)::int n FROM categories");
  if (cnt.rows[0].n === 0) {
    const seeds = [["news", "Новости проекта", "Важные объявления и обновления STANCE ONLINE.", "📢", 1], ["general", "Общий раздел", "Общение игроков, вопросы и обсуждения.", "💬", 2], ["guides", "Помощь и гайды", "Инструкции, советы и полезные материалы.", "📚", 3], ["complaints", "Жалобы", "Жалобы на игроков и разбор ситуаций.", "⚖️", 4], ["ideas", "Предложения", "Идеи по улучшению проекта.", "💡", 5], ["factions", "Организации", "Государственные и частные организации.", "🏛️", 6], ["market", "Рынок", "Игровые объявления и торговля.", "🛒", 7], ["technical", "Техническая поддержка", "Ошибки клиента, лаунчера и подключение.", "🛠️", 8]];
    for (const s of seeds) await pool.query("INSERT INTO categories(slug,name,description,icon,sort_order) VALUES($1,$2,$3,$4,$5) ON CONFLICT(slug) DO NOTHING", s);
  }

  // Администратор: логин/пароль только из переменных окружения Render.
  const envName = (process.env.ADMIN_USERNAME || "").trim(), envPass = process.env.ADMIN_PASSWORD || "";
  if (envName && envPass.length >= 8) {
    const key = envName.toLowerCase();
    if (/^[a-z0-9_]{3,24}$/.test(key)) {
      const ex = await pool.query("SELECT id,password_hash,role,is_banned FROM users WHERE username_key=$1", [key]);
      if (!ex.rowCount) {
        await pool.query("INSERT INTO users(username,username_key,password_hash,role) VALUES($1,$2,$3,'admin')", [envName, key, await bcrypt.hash(envPass, 12)]);
        console.log("Administrator account created from environment.");
      } else {
        const same = await bcrypt.compare(envPass, ex.rows[0].password_hash);
        if (!same || ex.rows[0].role !== "admin" || ex.rows[0].is_banned) {
          await pool.query("UPDATE users SET username=$2,password_hash=$3,role='admin',is_banned=FALSE WHERE id=$1", [ex.rows[0].id, envName, same ? ex.rows[0].password_hash : await bcrypt.hash(envPass, 12)]);
          console.log("Administrator account synchronized from environment.");
        } else console.log("Administrator account verified.");
      }
    } else console.error("ADMIN_USERNAME must be 3-24 characters: letters, numbers, underscore.");
  } else console.warn("ADMIN_USERNAME/ADMIN_PASSWORD missing or ADMIN_PASSWORD shorter than 8 characters; admin account was not synchronized.");
}

/* ---------- учёт просмотров: не чаще 1 раза в 30 минут на пользователя/IP и тему ---------- */
const viewSeen = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of viewSeen) if (t - v > 1800000) viewSeen.delete(k); }, 600000).unref();
function countView(req, topicId) {
  const key = (req.user ? "u" + req.user.id : "ip" + req.ip) + ":" + topicId, now = Date.now(), last = viewSeen.get(key);
  if (last && now - last < 1800000) return false;
  if (viewSeen.size > 50000) viewSeen.clear();
  viewSeen.set(key, now);
  return true;
}

/* ---------- публичное API ---------- */
app.get("/api/health", async (req, res) => { try { await pool.query("SELECT 1"); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } });
app.get("/api/me", (req, res) => res.json({ user: req.user ? userView(req.user) : null }));

app.post("/api/register", registerLimit, authLimit, async (req, res, next) => {
  try {
    const name = clean(req.body.username, 24), pass = typeof req.body.password === "string" ? req.body.password : "";
    if (!/^[A-Za-z0-9_]{3,24}$/.test(name)) return res.status(400).json({ error: "Ник: 3–24 символа, латиница, цифры и _." });
    if (pass.length < 8 || Buffer.byteLength(pass) > 72) return res.status(400).json({ error: "Пароль должен быть от 8 символов (не более 72 байт)." });
    const key = name.toLowerCase();
    if ((await pool.query("SELECT id FROM users WHERE username_key=$1", [key])).rowCount) return res.status(409).json({ error: "Такой ник уже занят." });
    const hash = await bcrypt.hash(pass, 12);
    const r = await pool.query("INSERT INTO users(username,username_key,password_hash) VALUES($1,$2,$3) RETURNING id,username,role,created_at", [name, key, hash]);
    req.session.regenerate(err => { if (err) return next(err); req.session.user = userView(r.rows[0]); res.status(201).json({ user: req.session.user }); });
  } catch (e) { if (e.code === "23505") return res.status(409).json({ error: "Такой ник уже занят." }); next(e); }
});

app.post("/api/login", authLimit, async (req, res, next) => {
  try {
    const key = clean(req.body.username, 24).toLowerCase(), pass = typeof req.body.password === "string" ? req.body.password : "";
    const r = await pool.query("SELECT * FROM users WHERE username_key=$1", [key]);
    const ok = await bcrypt.compare(pass, r.rowCount ? r.rows[0].password_hash : DUMMY_HASH);
    if (!r.rowCount || !ok) return res.status(401).json({ error: "Неверный ник или пароль." });
    if (r.rows[0].is_banned) return res.status(403).json({ error: "Аккаунт заблокирован администрацией." });
    req.session.regenerate(err => { if (err) return next(err); req.session.user = userView(r.rows[0]); res.json({ user: req.session.user }); });
  } catch (e) { next(e); }
});

app.post("/api/logout", (req, res, next) => req.session.destroy(e => {
  if (e) return next(e);
  res.clearCookie("stance.sid", { httpOnly: true, sameSite: "lax", secure: production });
  res.json({ ok: true });
}));

app.get("/api/categories", async (req, res, next) => {
  try {
    const r = await pool.query("SELECT c.id,c.slug,c.name,c.description,c.icon,(SELECT COUNT(*)::int FROM topics t WHERE t.category_id=c.id) topics_count,(SELECT COUNT(*)::int FROM posts p JOIN topics t ON t.id=p.topic_id WHERE t.category_id=c.id) posts_count FROM categories c ORDER BY c.sort_order,c.id");
    res.json({ categories: r.rows });
  } catch (e) { next(e); }
});

const SORTS = { active: "t.updated_at DESC", new: "t.created_at DESC", popular: "t.views DESC", replies: "replies DESC" };
app.get("/api/topics", async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(1000, parseInt(req.query.page, 10) || 1)), values = [], where = [];
    if (req.query.category) { values.push(clean(String(req.query.category), 40)); where.push("c.slug=$" + values.length); }
    if (req.query.q) {
      values.push("%" + clean(String(req.query.q), 60).replace(/[\\%_]/g, "\\$&") + "%");
      where.push("(t.title ILIKE $" + values.length + " OR t.body ILIKE $" + values.length + ")");
    }
    const order = SORTS[req.query.sort] || SORTS.active;
    const clause = where.length ? "WHERE " + where.join(" AND ") : "";
    const count = await pool.query("SELECT COUNT(*)::int total FROM topics t JOIN categories c ON c.id=t.category_id " + clause, values);
    values.push(15, (page - 1) * 15);
    const r = await pool.query("SELECT t.id,t.title,t.is_pinned,t.is_locked,t.views,t.created_at,t.updated_at,c.slug category_slug,c.name category_name,c.icon,u.username author,u.role author_role,COUNT(p.id)::int replies FROM topics t JOIN categories c ON c.id=t.category_id JOIN users u ON u.id=t.author_id LEFT JOIN posts p ON p.topic_id=t.id " + clause + " GROUP BY t.id,c.slug,c.name,c.icon,u.username,u.role ORDER BY t.is_pinned DESC," + order + ",t.id DESC LIMIT $" + (values.length - 1) + " OFFSET $" + values.length, values);
    const total = count.rows[0].total;
    res.json({ topics: r.rows, page, pages: Math.max(1, Math.ceil(total / 15)), total });
  } catch (e) { next(e); }
});

const POSTS_PER_PAGE = 30;
app.get("/api/topics/:id", async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректная тема." });
    const t = await pool.query("SELECT t.id,t.title,t.body,t.is_pinned,t.is_locked,t.views,t.created_at,t.updated_at,c.slug category_slug,c.name category_name,c.icon,u.username author,u.id author_id,u.role author_role FROM topics t JOIN categories c ON c.id=t.category_id JOIN users u ON u.id=t.author_id WHERE t.id=$1", [id]);
    if (!t.rowCount) return res.status(404).json({ error: "Тема не найдена." });
    if (countView(req, id)) { const v = await pool.query("UPDATE topics SET views=views+1 WHERE id=$1 RETURNING views", [id]); t.rows[0].views = v.rows[0].views; }
    const total = (await pool.query("SELECT COUNT(*)::int n FROM posts WHERE topic_id=$1", [id])).rows[0].n;
    const pages = Math.max(1, Math.ceil(total / POSTS_PER_PAGE)), page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
    const p = await pool.query("SELECT p.id,p.body,p.created_at,u.username author,u.id author_id,u.role FROM posts p JOIN users u ON u.id=p.author_id WHERE p.topic_id=$1 ORDER BY p.created_at ASC,p.id ASC LIMIT $2 OFFSET $3", [id, POSTS_PER_PAGE, (page - 1) * POSTS_PER_PAGE]);
    res.json({ topic: t.rows[0], posts: p.rows, page, pages, postsTotal: total });
  } catch (e) { next(e); }
});

app.post("/api/topics", auth, postLimit, async (req, res, next) => {
  try {
    const categoryId = toId(req.body.categoryId), title = clean(req.body.title, 100), body = clean(req.body.body, 5000);
    if (!categoryId || title.length < 5 || body.length < 10) return res.status(400).json({ error: "Выбери раздел, заголовок от 5 и текст от 10 символов." });
    if (!(await pool.query("SELECT id FROM categories WHERE id=$1", [categoryId])).rowCount) return res.status(400).json({ error: "Раздел не найден." });
    const r = await pool.query("INSERT INTO topics(category_id,author_id,title,body) VALUES($1,$2,$3,$4) RETURNING id", [categoryId, req.user.id, title, body]);
    res.status(201).json({ id: r.rows[0].id });
  } catch (e) { next(e); }
});

app.post("/api/topics/:id/posts", auth, postLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id), body = clean(req.body.body, 3000);
    if (!id || body.length < 2) return res.status(400).json({ error: "Сообщение должно содержать минимум 2 символа." });
    const t = await pool.query("SELECT is_locked FROM topics WHERE id=$1", [id]);
    if (!t.rowCount) return res.status(404).json({ error: "Тема не найдена." });
    if (t.rows[0].is_locked && req.user.role !== "admin") return res.status(403).json({ error: "Тема закрыта." });
    const r = await pool.query("INSERT INTO posts(topic_id,author_id,body) VALUES($1,$2,$3) RETURNING id", [id, req.user.id, body]);
    await pool.query("UPDATE topics SET updated_at=NOW() WHERE id=$1", [id]);
    res.status(201).json({ id: r.rows[0].id });
  } catch (e) { next(e); }
});

/* ---------- модерация (только admin, проверка на сервере) ---------- */
app.patch("/api/topics/:id/moderate", admin, adminLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректная тема." });
    const r = await pool.query("UPDATE topics SET is_pinned=COALESCE($2,is_pinned),is_locked=COALESCE($3,is_locked) WHERE id=$1 RETURNING id,is_pinned,is_locked", [id, typeof req.body.pinned === "boolean" ? req.body.pinned : null, typeof req.body.locked === "boolean" ? req.body.locked : null]);
    if (!r.rowCount) return res.status(404).json({ error: "Тема не найдена." });
    res.json({ topic: r.rows[0] });
  } catch (e) { next(e); }
});
app.delete("/api/topics/:id", admin, adminLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректная тема." });
    const r = await pool.query("DELETE FROM topics WHERE id=$1", [id]);
    if (!r.rowCount) return res.status(404).json({ error: "Тема не найдена." });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.delete("/api/posts/:id", admin, adminLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректное сообщение." });
    const r = await pool.query("DELETE FROM posts WHERE id=$1 RETURNING topic_id", [id]);
    if (!r.rowCount) return res.status(404).json({ error: "Ответ не найден." });
    await pool.query("UPDATE topics SET updated_at=NOW() WHERE id=$1", [r.rows[0].topic_id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ---------- админ-панель ---------- */
app.get("/api/admin/stats", admin, adminLimit, async (req, res, next) => {
  try {
    const r = await pool.query("SELECT (SELECT COUNT(*)::int FROM users) users,(SELECT COUNT(*)::int FROM users WHERE role='admin') admins,(SELECT COUNT(*)::int FROM users WHERE is_banned) banned,(SELECT COUNT(*)::int FROM topics) topics,(SELECT COUNT(*)::int FROM posts) posts,(SELECT COUNT(*)::int FROM categories) categories,(SELECT COUNT(*)::int FROM topics WHERE is_pinned) pinned,(SELECT COUNT(*)::int FROM topics WHERE is_locked) locked,(SELECT COUNT(*)::int FROM users WHERE created_at>NOW()-INTERVAL '7 days') users_7d,(SELECT COUNT(*)::int FROM topics WHERE created_at>NOW()-INTERVAL '7 days') topics_7d,(SELECT COUNT(*)::int FROM posts WHERE created_at>NOW()-INTERVAL '7 days') posts_7d,(SELECT COALESCE(SUM(views),0)::int FROM topics) views");
    res.json({ stats: r.rows[0] });
  } catch (e) { next(e); }
});

app.get("/api/admin/users", admin, adminLimit, async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(1000, parseInt(req.query.page, 10) || 1)), values = [];
    let where = "";
    if (req.query.q) { values.push("%" + clean(String(req.query.q), 24).toLowerCase().replace(/[\\%_]/g, "\\$&") + "%"); where = "WHERE u.username_key LIKE $1"; }
    const total = (await pool.query("SELECT COUNT(*)::int n FROM users u " + where, values)).rows[0].n;
    values.push(20, (page - 1) * 20);
    const r = await pool.query("SELECT u.id,u.username,u.role,u.is_banned,u.created_at,(SELECT COUNT(*)::int FROM topics t WHERE t.author_id=u.id) topics_count,(SELECT COUNT(*)::int FROM posts p WHERE p.author_id=u.id) posts_count FROM users u " + where + " ORDER BY u.created_at DESC,u.id DESC LIMIT $" + (values.length - 1) + " OFFSET $" + values.length, values);
    res.json({ users: r.rows, page, pages: Math.max(1, Math.ceil(total / 20)), total });
  } catch (e) { next(e); }
});

app.patch("/api/admin/users/:id", admin, adminLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректный пользователь." });
    if (String(id) === String(req.user.id)) return res.status(400).json({ error: "Нельзя менять права и блокировку самому себе." });
    const role = req.body.role === undefined ? null : req.body.role, banned = typeof req.body.banned === "boolean" ? req.body.banned : null;
    if (role !== null && !["user", "admin"].includes(role)) return res.status(400).json({ error: "Недопустимая роль." });
    if (role === null && banned === null) return res.status(400).json({ error: "Нечего менять." });
    const r = await pool.query("UPDATE users SET role=COALESCE($2,role),is_banned=COALESCE($3,is_banned) WHERE id=$1 RETURNING id,username,role,is_banned", [id, role, banned]);
    if (!r.rowCount) return res.status(404).json({ error: "Пользователь не найден." });
    if (banned) await pool.query("DELETE FROM user_sessions WHERE (sess->'user'->>'id')::bigint=$1", [id]);
    res.json({ user: r.rows[0] });
  } catch (e) { next(e); }
});

function categoryInput(b, partial) {
  const out = {}, name = clean(b.name, 60), description = clean(b.description, 180), icon = clean(b.icon, 12), slug = typeof b.slug === "string" ? b.slug.trim().toLowerCase() : "";
  if (!partial || b.name !== undefined) { if (name.length < 2) return { error: "Название: от 2 символов." }; out.name = name; }
  if (!partial || b.description !== undefined) { if (description.length < 3) return { error: "Описание: от 3 символов." }; out.description = description; }
  if (!partial || b.icon !== undefined) { if (!icon) return { error: "Укажите иконку (эмодзи)." }; out.icon = icon; }
  if (!partial) { if (!/^[a-z0-9-]{2,40}$/.test(slug)) return { error: "Slug: 2–40 символов, a-z, 0-9 и дефис." }; out.slug = slug; }
  if (b.sortOrder !== undefined) { const n = Number(b.sortOrder); if (!Number.isInteger(n) || n < 0 || n > 9999) return { error: "Порядок: целое число 0–9999." }; out.sort_order = n; }
  return { value: out };
}
app.post("/api/admin/categories", admin, adminLimit, async (req, res, next) => {
  try {
    const v = categoryInput(req.body, false);
    if (v.error) return res.status(400).json({ error: v.error });
    const o = v.value, next_order = o.sort_order ?? (await pool.query("SELECT COALESCE(MAX(sort_order),0)+1 n FROM categories")).rows[0].n;
    const r = await pool.query("INSERT INTO categories(slug,name,description,icon,sort_order) VALUES($1,$2,$3,$4,$5) RETURNING id", [o.slug, o.name, o.description, o.icon, next_order]);
    res.status(201).json({ id: r.rows[0].id });
  } catch (e) { if (e.code === "23505") return res.status(409).json({ error: "Раздел с таким slug уже есть." }); next(e); }
});
app.patch("/api/admin/categories/:id", admin, adminLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректный раздел." });
    const v = categoryInput(req.body, true);
    if (v.error) return res.status(400).json({ error: v.error });
    const o = v.value;
    const r = await pool.query("UPDATE categories SET name=COALESCE($2,name),description=COALESCE($3,description),icon=COALESCE($4,icon),sort_order=COALESCE($5,sort_order) WHERE id=$1 RETURNING id", [id, o.name ?? null, o.description ?? null, o.icon ?? null, o.sort_order ?? null]);
    if (!r.rowCount) return res.status(404).json({ error: "Раздел не найден." });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.delete("/api/admin/categories/:id", admin, adminLimit, async (req, res, next) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ error: "Некорректный раздел." });
    if ((await pool.query("SELECT 1 FROM topics WHERE category_id=$1 LIMIT 1", [id])).rowCount) return res.status(409).json({ error: "В разделе есть темы. Сначала удалите их." });
    const r = await pool.query("DELETE FROM categories WHERE id=$1", [id]);
    if (!r.rowCount) return res.status(404).json({ error: "Раздел не найден." });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

app.use("/api", (req, res) => res.status(404).json({ error: "Маршрут не найден." }));
app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Некорректный JSON." });
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Слишком большой запрос." });
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: "Ошибка сервера. Попробуйте позже." });
});

init().then(() => app.listen(port, "0.0.0.0", () => console.log("STANCE forum listening on " + port))).catch(e => { console.error("Database init failed", e); process.exit(1); });
process.on("SIGTERM", async () => { await pool.end(); process.exit(0); });
