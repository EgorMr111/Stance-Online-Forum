const express=require("express");
const session=require("express-session");
const PgSession=require("connect-pg-simple")(session);
const {Pool}=require("pg");
const bcrypt=require("bcryptjs");
const helmet=require("helmet");
const rateLimit=require("express-rate-limit");
const path=require("path");
const app=express(), production=process.env.NODE_ENV==="production", port=Number(process.env.PORT||3000);
if(!process.env.DATABASE_URL||!process.env.SESSION_SECRET||process.env.SESSION_SECRET.length<32){console.error("Set DATABASE_URL and SESSION_SECRET (32+ characters).");process.exit(1)}
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:production?{rejectUnauthorized:false}:false,options:"-c search_path=stance_forum",max:10});
app.disable("x-powered-by");app.set("trust proxy",1);
app.use(helmet({crossOriginEmbedderPolicy:false}));app.use(express.json({limit:"32kb"}));
app.use(session({store:new PgSession({pool,tableName:"user_sessions",createTableIfMissing:true}),name:"stance.sid",secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,secure:production,sameSite:"lax",maxAge:1209600000}}));
const authLimit=rateLimit({windowMs:900000,limit:12,message:{error:"Слишком много попыток. Попробуйте позже."}});
const postLimit=rateLimit({windowMs:60000,limit:8,message:{error:"Слишком часто. Подождите минуту."}});
const clean=(v,n)=>typeof v==="string"?v.replace(/\r\n?/g,"\n").trim().slice(0,n):"";
const auth=(req,res,next)=>req.session.user?next():res.status(401).json({error:"Войдите в аккаунт, чтобы продолжить."});
const admin=(req,res,next)=>req.session.user?.role==="admin"?next():res.status(403).json({error:"Недостаточно прав."});
const userView=u=>({id:u.id,username:u.username,role:u.role,createdAt:u.created_at});
async function init(){
 await pool.query("CREATE SCHEMA IF NOT EXISTS stance_forum");
 await pool.query("CREATE TABLE IF NOT EXISTS users(id BIGSERIAL PRIMARY KEY,username VARCHAR(24) NOT NULL,username_key VARCHAR(24) UNIQUE NOT NULL,password_hash TEXT NOT NULL,role VARCHAR(12) NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
 await pool.query("CREATE TABLE IF NOT EXISTS categories(id BIGSERIAL PRIMARY KEY,slug VARCHAR(40) UNIQUE NOT NULL,name VARCHAR(60) NOT NULL,description VARCHAR(180) NOT NULL,icon VARCHAR(12) NOT NULL,sort_order INTEGER NOT NULL)");
 await pool.query("CREATE TABLE IF NOT EXISTS topics(id BIGSERIAL PRIMARY KEY,category_id BIGINT NOT NULL REFERENCES categories(id),author_id BIGINT NOT NULL REFERENCES users(id),title VARCHAR(100) NOT NULL,body TEXT NOT NULL,is_pinned BOOLEAN NOT NULL DEFAULT FALSE,is_locked BOOLEAN NOT NULL DEFAULT FALSE,views INTEGER NOT NULL DEFAULT 0,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
 await pool.query("CREATE TABLE IF NOT EXISTS posts(id BIGSERIAL PRIMARY KEY,topic_id BIGINT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,author_id BIGINT NOT NULL REFERENCES users(id),body TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
 await pool.query("CREATE INDEX IF NOT EXISTS topics_category_updated_idx ON topics(category_id,updated_at DESC)");
 await pool.query("CREATE INDEX IF NOT EXISTS posts_topic_created_idx ON posts(topic_id,created_at ASC)");
 const seeds=[["news","Новости проекта","Важные объявления и обновления STANCE ONLINE.","📢",1],["general","Общий раздел","Общение игроков, вопросы и обсуждения.","💬",2],["guides","Помощь и гайды","Инструкции, советы и полезные материалы.","📚",3],["complaints","Жалобы","Жалобы на игроков и разбор ситуаций.","⚖️",4],["ideas","Предложения","Идеи по улучшению проекта.","💡",5],["factions","Организации","Государственные и частные организации.","🏛️",6],["market","Рынок","Игровые объявления и торговля.","🛒",7],["technical","Техническая поддержка","Ошибки клиента, лаунчера и подключение.","🛠️",8]];
 for(const s of seeds)await pool.query("INSERT INTO categories(slug,name,description,icon,sort_order) VALUES($1,$2,$3,$4,$5) ON CONFLICT(slug) DO NOTHING",s);
 if(process.env.ADMIN_USERNAME&&process.env.ADMIN_PASSWORD&&process.env.ADMIN_PASSWORD.length>=10){
  const name=process.env.ADMIN_USERNAME.trim(),key=name.toLowerCase();
  if(/^[a-z0-9_]{3,24}$/.test(key)){
   const hash=await bcrypt.hash(process.env.ADMIN_PASSWORD,12);
   await pool.query("INSERT INTO users(username,username_key,password_hash,role) VALUES($1,$2,$3,'admin') ON CONFLICT(username_key) DO UPDATE SET username=EXCLUDED.username,password_hash=EXCLUDED.password_hash,role='admin'",[name,key,hash]);
   console.log("Administrator account verified and synchronized from environment.");
  }else{console.error("ADMIN_USERNAME must be 3-24 characters: lowercase letters, numbers, underscore.");}
 }else{console.warn("ADMIN_USERNAME/ADMIN_PASSWORD missing or ADMIN_PASSWORD is shorter than 10 characters; admin account was not synchronized.");}
}
app.get("/api/health",async(req,res)=>{try{await pool.query("SELECT 1");res.json({ok:true})}catch{res.status(503).json({ok:false})}});
app.get("/api/me",(req,res)=>res.json({user:req.session.user||null}));
app.post("/api/register",authLimit,async(req,res,next)=>{try{
 const name=clean(req.body.username,24),pass=typeof req.body.password==="string"?req.body.password:"";
 if(!/^[A-Za-z0-9_]{3,24}$/.test(name))return res.status(400).json({error:"Ник: 3–24 символа, латиница, цифры и _."});
 if(pass.length<8||pass.length>72)return res.status(400).json({error:"Пароль должен быть от 8 до 72 символов."});
 const key=name.toLowerCase(),exists=await pool.query("SELECT id FROM users WHERE username_key=$1",[key]);if(exists.rowCount)return res.status(409).json({error:"Такой ник уже занят."});
 const hash=await bcrypt.hash(pass,12),r=await pool.query("INSERT INTO users(username,username_key,password_hash) VALUES($1,$2,$3) RETURNING id,username,role,created_at",[name,key,hash]);
 req.session.user=userView(r.rows[0]);res.status(201).json({user:req.session.user});
 }catch(e){if(e.code==="23505")return res.status(409).json({error:"Такой ник уже занят."});next(e)}});
app.post("/api/login",authLimit,async(req,res,next)=>{try{
 const key=clean(req.body.username,24).toLowerCase(),pass=typeof req.body.password==="string"?req.body.password:"",r=await pool.query("SELECT * FROM users WHERE username_key=$1",[key]);
 if(!r.rowCount||!(await bcrypt.compare(pass,r.rows[0].password_hash)))return res.status(401).json({error:"Неверный ник или пароль."});
 req.session.regenerate(err=>{if(err)return next(err);req.session.user=userView(r.rows[0]);res.json({user:req.session.user})});
 }catch(e){next(e)}});
app.post("/api/logout",(req,res,next)=>req.session.destroy(e=>{if(e)return next(e);res.clearCookie("stance.sid",{httpOnly:true,sameSite:"lax",secure:production});res.json({ok:true})}));
app.get("/api/categories",async(req,res,next)=>{try{const r=await pool.query("SELECT c.id,c.slug,c.name,c.description,c.icon,COUNT(DISTINCT t.id)::int topics_count,COUNT(DISTINCT p.id)::int posts_count FROM categories c LEFT JOIN topics t ON t.category_id=c.id LEFT JOIN posts p ON p.topic_id=t.id GROUP BY c.id ORDER BY c.sort_order");res.json({categories:r.rows})}catch(e){next(e)}});
app.get("/api/topics",async(req,res,next)=>{try{
 const page=Math.max(1,Math.min(1000,parseInt(req.query.page,10)||1)),values=[],where=[];
 if(req.query.category){values.push(clean(req.query.category,40));where.push("c.slug=$"+values.length)}
 if(req.query.q){values.push("%"+clean(req.query.q,60).replace(/[%_]/g,"\\\\$&")+"%");where.push("(t.title ILIKE $"+values.length+" OR t.body ILIKE $"+values.length+")")}
 const clause=where.length?"WHERE "+where.join(" AND "):"",count=await pool.query("SELECT COUNT(*)::int total FROM topics t JOIN categories c ON c.id=t.category_id "+clause,values);
 values.push(15,(page-1)*15);
 const r=await pool.query("SELECT t.id,t.title,t.body,t.is_pinned,t.is_locked,t.views,t.created_at,t.updated_at,c.slug category_slug,c.name category_name,c.icon,u.username author,COUNT(p.id)::int replies FROM topics t JOIN categories c ON c.id=t.category_id JOIN users u ON u.id=t.author_id LEFT JOIN posts p ON p.topic_id=t.id "+clause+" GROUP BY t.id,c.slug,c.name,c.icon,u.username ORDER BY t.is_pinned DESC,t.updated_at DESC LIMIT $"+(values.length-1)+" OFFSET $"+values.length,values);
 res.json({topics:r.rows,page,pages:Math.max(1,Math.ceil(count.rows[0].total/15)),total:count.rows[0].total});
 }catch(e){next(e)}});
app.get("/api/topics/:id",async(req,res,next)=>{try{
 const id=parseInt(req.params.id,10);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:"Некорректная тема."});
 await pool.query("UPDATE topics SET views=views+1 WHERE id=$1",[id]);
 const t=await pool.query("SELECT t.*,c.slug category_slug,c.name category_name,c.icon,u.username author,u.id author_id FROM topics t JOIN categories c ON c.id=t.category_id JOIN users u ON u.id=t.author_id WHERE t.id=$1",[id]);
 if(!t.rowCount)return res.status(404).json({error:"Тема не найдена."});
 const p=await pool.query("SELECT p.id,p.body,p.created_at,u.username author,u.id author_id,u.role FROM posts p JOIN users u ON u.id=p.author_id WHERE p.topic_id=$1 ORDER BY p.created_at ASC",[id]);res.json({topic:t.rows[0],posts:p.rows});
 }catch(e){next(e)}});
app.post("/api/topics",auth,postLimit,async(req,res,next)=>{try{
 const categoryId=parseInt(req.body.categoryId,10),title=clean(req.body.title,100),body=clean(req.body.body,5000);
 if(!Number.isSafeInteger(categoryId)||title.length<5||body.length<10)return res.status(400).json({error:"Выбери раздел, заголовок от 5 и текст от 10 символов."});
 const c=await pool.query("SELECT id FROM categories WHERE id=$1",[categoryId]);if(!c.rowCount)return res.status(400).json({error:"Раздел не найден."});
 const r=await pool.query("INSERT INTO topics(category_id,author_id,title,body) VALUES($1,$2,$3,$4) RETURNING id",[categoryId,req.session.user.id,title,body]);res.status(201).json({id:r.rows[0].id});
 }catch(e){next(e)}});
app.post("/api/topics/:id/posts",auth,postLimit,async(req,res,next)=>{try{
 const id=parseInt(req.params.id,10),body=clean(req.body.body,3000);if(!Number.isSafeInteger(id)||id<1||body.length<2)return res.status(400).json({error:"Сообщение должно содержать минимум 2 символа."});
 const t=await pool.query("SELECT is_locked FROM topics WHERE id=$1",[id]);if(!t.rowCount)return res.status(404).json({error:"Тема не найдена."});if(t.rows[0].is_locked&&req.session.user.role!=="admin")return res.status(403).json({error:"Тема закрыта."});
 const r=await pool.query("INSERT INTO posts(topic_id,author_id,body) VALUES($1,$2,$3) RETURNING id",[id,req.session.user.id,body]);await pool.query("UPDATE topics SET updated_at=NOW() WHERE id=$1",[id]);res.status(201).json({id:r.rows[0].id});
 }catch(e){next(e)}});
app.patch("/api/topics/:id/moderate",admin,async(req,res,next)=>{try{
 const id=parseInt(req.params.id,10),r=await pool.query("UPDATE topics SET is_pinned=COALESCE($2,is_pinned),is_locked=COALESCE($3,is_locked) WHERE id=$1 RETURNING id,is_pinned,is_locked",[id,typeof req.body.pinned==="boolean"?req.body.pinned:null,typeof req.body.locked==="boolean"?req.body.locked:null]);
 if(!r.rowCount)return res.status(404).json({error:"Тема не найдена."});res.json({topic:r.rows[0]});
 }catch(e){next(e)}});
app.delete("/api/topics/:id",admin,async(req,res,next)=>{try{const r=await pool.query("DELETE FROM topics WHERE id=$1",[parseInt(req.params.id,10)]);if(!r.rowCount)return res.status(404).json({error:"Тема не найдена."});res.json({ok:true})}catch(e){next(e)}});
app.delete("/api/posts/:id",admin,async(req,res,next)=>{try{const r=await pool.query("DELETE FROM posts WHERE id=$1 RETURNING topic_id",[parseInt(req.params.id,10)]);if(!r.rowCount)return res.status(404).json({error:"Ответ не найден."});await pool.query("UPDATE topics SET updated_at=NOW() WHERE id=$1",[r.rows[0].topic_id]);res.json({ok:true})}catch(e){next(e)}});
app.use(express.static(path.join(__dirname,"public")));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.use((err,req,res,next)=>{console.error(err);if(!res.headersSent)res.status(500).json({error:"Ошибка сервера. Попробуйте позже."})});
init().then(()=>app.listen(port,"0.0.0.0",()=>console.log("STANCE forum listening on "+port))).catch(e=>{console.error("Database init failed",e);process.exit(1)});
process.on("SIGTERM",async()=>{await pool.end();process.exit(0)});
