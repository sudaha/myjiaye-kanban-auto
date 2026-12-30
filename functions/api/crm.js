import { recordVisit } from "../_shared/visit.js";
// 内部协作 CRM API v2（Cloudflare Pages Functions + KV，复用 ABANDONED namespace）
// 多账号体系：邮箱注册 → 管理员审批 → 登录使用；管理员可停用/启用/删除成员。
// 管理员：主密码（SHA-256 哈希存于下方）登录，登录时 email 填 "admin" 或留空。
// 成员密码：PBKDF2-SHA256（10 万轮，随机盐）哈希存储，前端不持有明文。
// 会话：crm:tok:<token> -> "admin" 或 邮箱（TTL 7 天）；crm:utok:<email> -> token 列表（踢出用）。
// 登录失败不限时锁定（LOCK_ENABLED=false，2026-12-28 按用户要求取消）；
// crm:fail / crm:fail:<email> 仍记录连续失败次数供排查，但不再拦截登录。
// KV 键：
//   crm:records        -> {id: record} 全部客户/项目档案
//   crm:opps           -> {id: opp}    全部商机（挂在客户档案下，可独立跟进）
//   crm:trash          -> {id: {record, kind, ...}}  kind: 缺省/\"rec\"=档案，\"opp\"=商机
//   crm:users          -> {email: {email,name,salt,hash,status,created,last_login}}
//   crm:tok:<token>    -> "admin" | email（TTL 7 天）
//   crm:utok:<email>   -> JSON [token]（TTL 7 天，随会话）
//   crm:fail           -> 管理员连续失败次数（TTL 10 分钟）
//   crm:fail:<email>   -> 成员连续失败次数（TTL 10 分钟）
//   crm:lock / crm:lock:<email> -> "1"（TTL 15 分钟）仅在 LOCK_ENABLED 时写入与判定
//   crm:file:<uuid>    -> base64 附件内容
const ADMIN_SHA = "54e90aecfb2e1783422add27903eaa5ba85d9491802de80542af4803c1deb431";
const TOKEN_TTL = 60 * 60 * 24 * 7;
// 登录失败不再限时锁定（用户 2026-12-28 明确要求取消 15 分钟冷冻）。
// 仍保留失败计数用于排查与审计，只是不再据此拦截登录。
const LOCK_ENABLED = false;
const MAX_FAIL = 5;
const LOCK_TTL = 15 * 60;
const MAX_B64 = 34000000; // ≈25MB 二进制
const PBKDF2_ITER = 100000;

const STAGES = ["线索", "跟进中", "已投标", "中标", "丢单"];
// 商机阶段：与档案阶段分开——档案是"这个客户现在怎么样"，商机是"这一单走到哪一步"
const OPP_STAGES = ["初步接触", "需求确认", "方案报价", "投标中", "赢单", "输单", "暂停"];
// 与前端 CRM_SOURCES 必须一致；不一致时 cleanRecord/cleanOpp 会把它静默改写成"其他"
const SOURCES = ["央采", "国铁", "保利", "欣奕华", "中化", "其他"];
// 全年营收目标（2026-12-29 用户给定口径，同日晚些时候更正为 3500 万）：
// 公司 3500 万，三个组的截止今日完成额。年度按农历（春节 → 除夕）。
// 队目标用户未给定，默认 0 = 未设定，绝不擅自平摊；需要时由管理员单独填写。
const YEAR_GOAL_KEY = "crm:year_goal";
const YEAR_GOAL_DEFAULT = {
  year: 2026,
  target: 35000000,
  teams: [
    { name: "华方聚力队", done: 6602340, target: 0 },
    { name: "梦之队", done: 4998383, target: 0 },
    { name: "冲锋队", done: 14800472, target: 0 },
  ],
};
const KB_CATS = ["制度流程", "产品知识", "投标经验", "常用资料", "客户洞察", "其他"];
const DRIVE_CATS = ["报价单", "项目案例", "资质文件", "其他"];
const DRIVE_MAX_B64 = 40 * 1024 * 1024; // ≈30MB 二进制

// 档案归属：旧数据无 owner 视为管理员创建
function ownerOf(rec) { return (rec && rec.owner) || "admin"; }
// 被授予「管理权限」的成员（users[email].role === "manager"）可查看全部客户与商机。
// 该权限只放开数据可见性，不含账号审批/停用/重置密码/改主密码/操作日志——那些仍限主管理员。
async function isManager(env, identity) {
  if (!identity || identity === "admin") return false;
  const users = (await env.ABANDONED.get("crm:users", "json")) || {};
  return !!(users[identity] && users[identity].role === "manager");
}
// 管理员可操作全部；成员仅可操作自己的
function canTouch(identity, owner, seeAll) { return identity === "admin" || !!seeAll || owner === identity; }

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256hex(s) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

async function pbkdf2hex(password, saltBuf) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: saltBuf, iterations: PBKDF2_ITER, hash: "SHA-256" }, key, 256));
}

async function issueToken(env, identity) {
  const token = crypto.randomUUID();
  let val = identity;
  if (identity === "admin") {
    const epoch = await env.ABANDONED.get("crm:admin_epoch");
    if (epoch) val = "admin@" + epoch;
  }
  await env.ABANDONED.put("crm:tok:" + token, val, { expirationTtl: TOKEN_TTL });
  // 管理员会话同样入册（crm:atok），否则换密码后旧令牌 7 天内无法作废
  const key = identity === "admin" ? "crm:atok" : "crm:utok:" + identity;
  let arr = (await env.ABANDONED.get(key, "json")) || [];
  arr.push(token);
  await env.ABANDONED.put(key, JSON.stringify(arr.slice(-20)), { expirationTtl: TOKEN_TTL });
  return token;
}

async function revokeAdminTokens(env) {
  const arr = (await env.ABANDONED.get("crm:atok", "json")) || [];
  for (const t of arr) await env.ABANDONED.delete("crm:tok:" + t);
  await env.ABANDONED.delete("crm:atok");
}

async function revokeUserTokens(env, email) {
  const arr = (await env.ABANDONED.get("crm:utok:" + email, "json")) || [];
  for (const t of arr) await env.ABANDONED.delete("crm:tok:" + t);
  await env.ABANDONED.delete("crm:utok:" + email);
}

// 返回身份："admin" 或 邮箱字符串；无效返回 null
async function identityOf(env, t) {
  if (!t || typeof t !== "string" || t.length !== 36) return null;
  const v = await env.ABANDONED.get("crm:tok:" + t);
  if (!v) return null;
  const epoch = await env.ABANDONED.get("crm:admin_epoch");
  if (epoch) {
    // 换过主密码：只认换密后签发的 admin@<epoch>；旧版 admin 与 v1 遗留 "1" 一律作废
    if (v === "admin@" + epoch) return "admin";
    if (v === "admin" || v === "1" || v.indexOf("admin@") === 0) return null;
    return v; // 成员邮箱不受换密影响（其会话由 crm:utok 单独吊销）
  }
  return v === "1" ? "admin" : v; // "1" 为 v1 共享口令遗留会话，等同管理员
}

async function failCount(env, key, lockKey) {
  const n = (Number(await env.ABANDONED.get(key)) || 0) + 1;
  if (LOCK_ENABLED && n >= MAX_FAIL) {
    await env.ABANDONED.put(lockKey, "1", { expirationTtl: LOCK_TTL });
    await env.ABANDONED.delete(key);
    return "locked";
  }
  await env.ABANDONED.put(key, String(n), { expirationTtl: 10 * 60 });
  return "bad password";
}

function cleanRecord(r) {
  if (!r || typeof r !== "object" || !r.id) return null;
  const rec = {
    id: String(r.id).slice(0, 64),
    // 必须 trim：只填空格也能过 !name 判定，会造出一条看不见却占 id 的档案
    name: String(r.name || "").trim().slice(0, 120),
    source: SOURCES.indexOf(r.source) >= 0 ? r.source : "其他",
    contact: String(r.contact || "").slice(0, 120),
    budget: String(r.budget || "").slice(0, 40),
    stage: STAGES.indexOf(r.stage) >= 0 ? r.stage : "线索",
    next_at: String(r.next_at || "").slice(0, 16), // 下次跟进时间，工作台日程与待跟进的唯一数据源
    notes: String(r.notes || "").slice(0, 4000),
    follows: (Array.isArray(r.follows) ? r.follows : [])
      .slice(0, 200)
      .map((f) => ({
        at: String((f && f.at) || "").slice(0, 16),
        text: String((f && f.text) || "").slice(0, 2000),
      })),
    files: (Array.isArray(r.files) ? r.files : [])
      .slice(0, 50)
      .map((f) => ({
        id: String((f && f.id) || "").slice(0, 64),
        name: String((f && f.name) || "").slice(0, 120),
        size: Number(f && f.size) || 0,
        at: String((f && f.at) || "").slice(0, 16),
      })),
  };
  if (!rec.name) return null;
  rec.updated = new Date().toISOString().slice(0, 16).replace("T", " ");
  return rec;
}

function cleanOpp(o) {
  if (!o || typeof o !== "object" || !o.id) return null;
  const amt = Number(o.amount_num);
  const opp = {
    id: String(o.id).slice(0, 64),
    name: String(o.name || "").trim().slice(0, 120),
    // 关联的客户档案 id；customer 冗余存一份名称，档案被删后商机仍能显示归属
    record_id: String(o.record_id || "").slice(0, 64),
    customer: String(o.customer || "").slice(0, 120),
    source: SOURCES.indexOf(o.source) >= 0 ? o.source : "其他",
    stage: OPP_STAGES.indexOf(o.stage) >= 0 ? o.stage : "初步接触",
    amount: String(o.amount || "").slice(0, 40),
    amount_num: isFinite(amt) && amt > 0 ? Math.round(amt) : 0,
    expect_at: String(o.expect_at || "").slice(0, 10),
    next_at: String(o.next_at || "").slice(0, 16),
    competitor: String(o.competitor || "").slice(0, 120),
    notes: String(o.notes || "").slice(0, 4000),
    follows: (Array.isArray(o.follows) ? o.follows : [])
      .slice(0, 200)
      .map((f) => ({
        at: String((f && f.at) || "").slice(0, 16),
        text: String((f && f.text) || "").slice(0, 2000),
      })),
  };
  if (!opp.name) return null;
  opp.updated = new Date().toISOString().slice(0, 16).replace("T", " ");
  return opp;
}

function cleanKB(k) {
  if (!k || typeof k !== "object" || !k.id) return null;
  const item = {
    id: String(k.id).slice(0, 64),
    title: String(k.title || "").trim().slice(0, 120),
    category: KB_CATS.indexOf(k.category) >= 0 ? k.category : "其他",
    content: String(k.content || "").slice(0, 20000),
    scope: k.scope === "private" ? "private" : "all",
  };
  if (!item.title) return null;
  item.updated = new Date().toISOString().slice(0, 16).replace("T", " ");
  return item;
}

// 金额清洗：只接受 0 ~ 1e12 的有限数，非法值一律回落到 fallback，绝不把 NaN 写进 KV
function moneyNum(v, fallback) {
  const n = Number(v);
  if (!isFinite(n) || n < 0) return fallback;
  return Math.min(Math.round(n), 1e12);
}

function cleanYearGoal(g) {
  if (!g || typeof g !== "object") return null;
  const year = Number(g.year);
  const teams = (Array.isArray(g.teams) ? g.teams : []).slice(0, 12).map((t) => ({
    name: String((t && t.name) || "").trim().slice(0, 20),
    done: moneyNum(t && t.done, 0),
    target: moneyNum(t && t.target, 0),
  })).filter((t) => t.name);
  const yearOk = isFinite(year) && year >= 2000 && year <= 2100;
  return {
    year: yearOk ? Math.round(year) : new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear(),
    target: moneyNum(g.target, 0),
    teams,
  };
}

// 合计口径：公司已完成 = 各队已完成之和（不另存一份，避免两处数字打架）
function yearGoalDone(teams) {
  return (teams || []).reduce((s, t) => s + (Number(t.done) || 0), 0);
}

function userView(u) {
  return { email: u.email, name: u.name || "", status: u.status, role: u.role === "manager" ? "manager" : "user",
    created: u.created || "", last_login: u.last_login || "" };
}

// ---- 阿里云邮件推送（DirectMail）RPC v1.0 签名发送 ----
// 凭据存 KV crm:mailcfg = {ak, sk, from}，不进代码仓库。
async function hmacSha1B64(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret + "&"),
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

async function aliSendMail(cfg, to, subject, html) {
  const enc = (s) => encodeURIComponent(s).replace(/\+/g, "%20").replace(/\*/g, "%2A").replace(/%7E/g, "~");
  const params = {
    Action: "SingleSendMail", Version: "2015-11-23", RegionId: "cn-hangzhou",
    Format: "JSON", AccessKeyId: cfg.ak,
    SignatureMethod: "HMAC-SHA1", SignatureVersion: "1.0",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    SignatureNonce: crypto.randomUUID(),
    AccountName: cfg.from, ToAddress: to, Subject: subject, HtmlBody: html,
    ReplyToAddress: "true", AddressType: "1",
  };
  const canon = Object.keys(params).sort().map((k) => enc(k) + "=" + enc(params[k])).join("&");
  const sign = await hmacSha1B64(cfg.sk, "POST&%2F&" + enc(canon));
  const body = new URLSearchParams({ ...params, Signature: sign }).toString();
  const r = await fetch("https://dm.aliyuncs.com/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const d = await r.json();
  if (d.Code) throw new Error(d.Message || "SendMail " + d.Code);
  return d;
}

// ---- 阿里云 OSS（公司云盘存储，V1 签名；cfg 存 KV crm:ossconfig {ak,sk,endpoint,bucket}） ----
// 注意：OSS V1 签名的 HMAC key 是裸 Secret（不拼 "&"，与 DirectMail 的 hmacSha1B64 不同）
async function hmacRawB64(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

async function ossReq(cfg, method, key, body, contentType, subresources) {
  const date = new Date().toUTCString();
  let resource = "/" + cfg.bucket + "/";
  let url = "https://" + cfg.bucket + "." + cfg.endpoint + "/";
  if (key) {
    resource += key;
    url += key.split("/").map(encodeURIComponent).join("/");
  } else if (subresources) {
    // ListObjectsV2：子资源按字典序参与签名
    const parts = Object.keys(subresources).sort().map((k) => k + "=" + subresources[k]);
    url += "?" + parts.join("&");
    resource += "?" + parts.join("&");
  }
  const stringToSign = method + "\n" + "\n" + (contentType || "") + "\n" + date + "\n" + resource;
  const sig = await hmacRawB64(cfg.sk, stringToSign);
  const headers = { Date: date, Authorization: "OSS " + cfg.ak + ":" + sig };
  if (contentType) headers["Content-Type"] = contentType;
  const res = await fetch(url, { method, headers, body: body || undefined });
  if (!res.ok) {
    const t = await res.text();
    throw new Error("OSS " + res.status + "：" + t.slice(0, 140));
  }
  return res;
}

// 签名直链（V1 presign）。OSS 默认域名会强制返回 Content-Disposition: attachment，
// 所以浏览器原生下载就能落盘：不必把文件读成 base64 再塞进 JSON。
// 25MB 的文件走 base64 会变成约 35MB 响应，既撞 Workers 体积/CPU 限制，
// 前端 atob + 逐字节循环也会把主线程卡死，用户侧表现就是"点下载没反应"。
async function ossPresignGet(cfg, key, ttlSec, fileName) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  let resource = "/" + cfg.bucket + "/" + key;
  let qs = "OSSAccessKeyId=" + encodeURIComponent(cfg.ak) + "&Expires=" + exp;
  if (fileName) {
    // 签名用未编码原值，URL 里再编码；中文文件名走 RFC 5987
    const disp = "attachment; filename*=UTF-8''" + encodeURIComponent(fileName);
    resource += "?response-content-disposition=" + disp;
    qs += "&response-content-disposition=" + encodeURIComponent(disp);
  }
  const sig = await hmacRawB64(cfg.sk, "GET\n\n\n" + exp + "\n" + resource);
  return "https://" + cfg.bucket + "." + cfg.endpoint + "/" +
    key.split("/").map(encodeURIComponent).join("/") +
    "?" + qs + "&Signature=" + encodeURIComponent(sig);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

// 回收站：删除的档案先入 crm:trash，7 天内可恢复，超期惰性清除（含其附件）
const TRASH_TTL = 7 * 24 * 60 * 60 * 1000;

async function purgeTrash(env) {
  const trash = (await env.ABANDONED.get("crm:trash", "json")) || {};
  const now = Date.now();
  const expired = Object.keys(trash).filter((k) => now - Date.parse(trash[k].deleted_at) > TRASH_TTL);
  if (!expired.length) return;
  for (const k of expired) {
    const name = ((trash[k] || {}).record || {}).name || k;
    for (const f of ((trash[k] || {}).record || {}).files || []) {
      await env.ABANDONED.delete("crm:file:" + f.id);
    }
    delete trash[k];
    await addLog(env, "system", "回收站超期清除", name, k);
  }
  await env.ABANDONED.put("crm:trash", JSON.stringify(trash));
}

// 操作日志：谁在什么时候对什么做了什么，最多保留 500 条（KV 键 crm:log）
async function addLog(env, who, action, target, detail) {
  try {
    const logs = (await env.ABANDONED.get("crm:log", "json")) || [];
    logs.unshift({
      at: new Date().toISOString().slice(0, 16).replace("T", " "),
      who: String(who || "").slice(0, 80),
      action: String(action || "").slice(0, 20),
      target: String(target || "").slice(0, 120),
      detail: String(detail || "").slice(0, 64),
    });
    await env.ABANDONED.put("crm:log", JSON.stringify(logs.slice(0, 500)));
  } catch (e) {}
}

export async function onRequestPost(context) {
  const env = context.env;
  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const action = body.action;
  const identity = await identityOf(env, context.request.headers.get("x-crm-token"));

  // ---- register：自助注册（不发验证邮件，邮箱即账号，需管理员审批） ----
  if (action === "register") {
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const name = String(body.name || "").trim().slice(0, 20);
    const pw = String(body.password || "");
    // 真实姓名必填：前端校验可被绕过，服务端必须同样拦（管理员靠姓名识别申请人）
    if (name.length < 2) return json({ ok: false, error: "请填写真实姓名（至少 2 个字）" }, 400);
    if (!/^[\u4e00-\u9fa5A-Za-z·\s]+$/.test(name)) {
      return json({ ok: false, error: "真实姓名只能是中文或英文，不含数字与符号" }, 400);
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: "邮箱格式不正确" }, 400);
    if (pw.length < 8) return json({ ok: false, error: "密码至少 8 位" }, 400);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    if (users[email]) return json({ ok: false, error: "该邮箱已注册或已提交申请" }, 409);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const u = {
      email, name,
      salt: hex(salt),
      hash: await pbkdf2hex(pw, salt),
      status: "pending",
      created: new Date().toISOString().slice(0, 16).replace("T", " "),
      last_login: "",
    };
    users[email] = u;
    await env.ABANDONED.put("crm:users", JSON.stringify(users));
    await addLog(env, email, "注册申请", name || "");
    return json({ ok: true, status: "pending" });
  }

  // ---- auth：管理员主密码 或 成员邮箱+密码 ----
  if (action === "auth") {
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const pw = String(body.password || "");
    // 管理员：邮箱留空或填 admin，校验主密码
    if (!email || email === "admin") {
      if (LOCK_ENABLED && (await env.ABANDONED.get("crm:lock"))) return json({ ok: false, error: "locked" }, 403);
      // 迁移后主密码按 PBKDF2 加盐存 KV，公开仓库里的常量不再参与判定；
      // 只有 crm:admincred 尚未写入时才回退到旧常量，保证换密前不会把管理员锁在门外。
      const cred = await env.ABANDONED.get("crm:admincred", "json");
      let okAdmin = false;
      if (cred && cred.salt && cred.hash) {
        const asalt = Uint8Array.from(String(cred.salt).match(/../g).map((b) => parseInt(b, 16)));
        okAdmin = !!pw && (await pbkdf2hex(pw, asalt)) === cred.hash;
      } else {
        okAdmin = !!pw && (await sha256hex(pw)) === ADMIN_SHA;
      }
      if (okAdmin) {
        await env.ABANDONED.delete("crm:fail");
        await recordVisit(env, context.request, { kind: "member", ok: true, who: "admin", name: "管理员" });
        return json({ ok: true, token: await issueToken(env, "admin"), role: "admin", identity: "admin" });
      }
      await recordVisit(env, context.request, { kind: "member", ok: false, who: "admin", note: "主密码错误" });
      return json({ ok: false, error: await failCount(env, "crm:fail", "crm:lock") }, 403);
    }
    // 成员
    if (LOCK_ENABLED && (await env.ABANDONED.get("crm:lock:" + email))) return json({ ok: false, error: "locked" }, 403);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    const u = users[email];
    if (!u) {
      await recordVisit(env, context.request, { kind: "member", ok: false, who: email, note: "账号不存在" });
      return json({ ok: false, error: "账号不存在" }, 404);
    }
    if (u.status === "pending") {
      await recordVisit(env, context.request, { kind: "member", ok: false, who: email, note: "待审批" });
      return json({ ok: false, error: "pending" }, 403);
    }
    if (u.status === "banned") {
      await recordVisit(env, context.request, { kind: "member", ok: false, who: email, note: "已停用" });
      return json({ ok: false, error: "banned" }, 403);
    }
    const salt = Uint8Array.from(u.salt.match(/../g).map((b) => parseInt(b, 16)));
    if ((await pbkdf2hex(pw, salt)) !== u.hash) {
      await recordVisit(env, context.request, { kind: "member", ok: false, who: email, note: "密码错误" });
      return json({ ok: false, error: await failCount(env, "crm:fail:" + email, "crm:lock:" + email) }, 403);
    }
    await env.ABANDONED.delete("crm:fail:" + email);
    u.last_login = new Date().toISOString().slice(0, 16).replace("T", " ");
    await env.ABANDONED.put("crm:users", JSON.stringify(users));
    await recordVisit(env, context.request, { kind: "member", ok: true, who: email, name: u.name || "" });
    return json({ ok: true, token: await issueToken(env, email), role: u.role === "manager" ? "manager" : "user",
      name: u.name || "", identity: email });
  }

  // ---- forgot_pw：发送重置验证码（账号须存在且已审批；验证码 10 分钟有效；每邮箱 10 分钟最多 5 次） ----
  if (action === "forgot_pw") {
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    const u = users[email];
    if (!u || u.status !== "active") return json({ ok: false, error: "账号不存在或未激活" }, 404);
    const rcnt = (Number(await env.ABANDONED.get("crm:pwcr:" + email)) || 0) + 1;
    if (rcnt > 5) return json({ ok: false, error: "发送过于频繁，请 10 分钟后再试" }, 429);
    try {
      const cfg = await env.ABANDONED.get("crm:mailcfg", "json");
      if (!cfg || !cfg.ak) throw new Error("邮件通道未配置，请联系管理员");
      const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b % 10).join("");
      await env.ABANDONED.put("crm:pwc:" + email, code, { expirationTtl: 10 * 60 });
      await env.ABANDONED.put("crm:pwcr:" + email, String(rcnt), { expirationTtl: 10 * 60 });
      const html = '<div style="font-family:sans-serif;max-width:480px">' +
        "<h3 style=\"color:#1f4634\">内部协作区密码重置</h3>" +
        "<p>你收到此邮件是因为在 " + "kanban.myjiaye.top" + " 申请了密码重置。</p>" +
        '<p style="font-size:24px;letter-spacing:6px;font-weight:700;color:#1f4634">' + code + "</p>" +
        "<p>验证码 10 分钟内有效。如非本人操作，请忽略此邮件。</p></div>";
      await aliSendMail(cfg, email, "内部协作区密码重置验证码", html);
    } catch (e) {
      await env.ABANDONED.delete("crm:pwc:" + email);
      return json({ ok: false, error: "验证码发送失败：" + (e && e.message ? e.message : e) }, 503);
    }
    return json({ ok: true });
  }

  // ---- reset_by_code：凭邮箱验证码重置密码（验证码 5 次试错即作废） ----
  if (action === "reset_by_code") {
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const code = String(body.code || "").replace(/\D/g, "");
    const pw = String(body.password || "");
    if (pw.length < 8) return json({ ok: false, error: "密码至少 8 位" }, 400);
    const fk = "crm:pwcfail:" + email;
    if ((Number(await env.ABANDONED.get(fk)) || 0) >= 5) {
      return json({ ok: false, error: "验证码试错次数过多，请重新获取" }, 403);
    }
    const stored = await env.ABANDONED.get("crm:pwc:" + email);
    if (!stored || stored !== code) {
      const n = (Number(await env.ABANDONED.get(fk)) || 0) + 1;
      await env.ABANDONED.put(fk, String(n), { expirationTtl: 10 * 60 });
      return json({ ok: false, error: "验证码错误或已过期" }, 403);
    }
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    if (!users[email]) return json({ ok: false, error: "账号不存在" }, 404);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    users[email].salt = hex(salt);
    users[email].hash = await pbkdf2hex(pw, salt);
    await env.ABANDONED.put("crm:users", JSON.stringify(users));
    await env.ABANDONED.delete("crm:pwc:" + email);
    await env.ABANDONED.delete(fk);
    await env.ABANDONED.delete("crm:pwcr:" + email);
    await revokeUserTokens(env, email);
    await addLog(env, email, "自助重置密码", "");
    return json({ ok: true });
  }

  // ---- 以下接口全部需要有效会话 ----
  if (!identity) return json({ ok: false, error: "forbidden" }, 403);
  // 数据可见范围：主管理员或已获「管理权限」的成员看全部；普通成员只看自己
  const seeAll = identity === "admin" || (await isManager(env, identity));

  // ---- 管理员：用户管理 ----
  if (action === "users") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    return json({ ok: true, users: Object.values(users).map(userView) });
  }
  if (["approve", "ban", "unban", "user_del"].indexOf(action) >= 0) {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    if (!users[email]) return json({ ok: false, error: "not found" }, 404);
    const _actName = { approve: "审批通过", ban: "停用账号", unban: "恢复账号", user_del: "删除账号" }[action];
    if (action === "approve") users[email].status = "active";
    if (action === "unban") users[email].status = "active";
    if (action === "ban") {
      users[email].status = "banned";
      await revokeUserTokens(env, email); // 踢出：立即作废其会话
    }
    if (action === "user_del") {
      await revokeUserTokens(env, email);
      delete users[email];
    }
    await env.ABANDONED.put("crm:users", JSON.stringify(users));
    await addLog(env, "admin", _actName, email);
    return json({ ok: true, email, status: users[email] ? users[email].status : "deleted" });
  }
  // ---- 管理员：授予/撤销成员的管理权限（只放开数据可见性，不含账号管理） ----
  if (action === "set_role") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const role = String(body.role || "").trim();
    if (["user", "manager"].indexOf(role) < 0) return json({ ok: false, error: "role 只能是 user 或 manager" }, 400);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    if (!users[email]) return json({ ok: false, error: "not found" }, 404);
    if (users[email].status !== "active") return json({ ok: false, error: "仅已审批启用的账号可授予管理权限" }, 400);
    if (users[email].role === role) return json({ ok: true, email, role, unchanged: true });
    users[email].role = role;
    await env.ABANDONED.put("crm:users", JSON.stringify(users));
    // 角色变了就作废其会话，强制重新登录取新角色，避免前后端角色不一致
    await revokeUserTokens(env, email);
    await addLog(env, "admin", role === "manager" ? "授予管理权限" : "撤销管理权限", email);
    return json({ ok: true, email, role });
  }
  if (action === "reset_pw") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 80);
    const users = (await env.ABANDONED.get("crm:users", "json")) || {};
    if (!users[email]) return json({ ok: false, error: "not found" }, 404);
    let pw = String(body.password || "");
    let generated = false;
    if (pw.length < 8) {
      const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
      pw = Array.from(crypto.getRandomValues(new Uint8Array(10))).map((b) => abc[b % abc.length]).join("");
      generated = true;
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    users[email].salt = hex(salt);
    users[email].hash = await pbkdf2hex(pw, salt);
    users[email].status = "active"; // 重置即恢复可用
    await env.ABANDONED.put("crm:users", JSON.stringify(users));
    await revokeUserTokens(env, email); // 旧会话立即作废
    await addLog(env, "admin", "重置密码", email);
    return json({ ok: true, email, new_password: pw, generated });
  }
  // ---- 管理员：更换主密码（加盐存 KV，并作废换密前的全部管理员会话） ----
  if (action === "set_admin_pw") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const pw = String(body.password || "");
    if (pw.length < 8) return json({ ok: false, error: "主密码至少 8 位" }, 400);
    const asalt = crypto.getRandomValues(new Uint8Array(16));
    const epoch = String(Date.now());
    await env.ABANDONED.put("crm:admincred", JSON.stringify({
      salt: hex(asalt), hash: await pbkdf2hex(pw, asalt),
      updated: new Date().toISOString().slice(0, 16).replace("T", " "),
    }));
    await env.ABANDONED.put("crm:admin_epoch", epoch);
    await revokeAdminTokens(env);
    await addLog(env, "admin", "更换主密码", "");
    return json({ ok: true, need_relogin: true });
  }

  // ---- 数据接口：客户档案按归属私有化（管理员可见全部并标注归属） ----
  if (action === "list") {
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    const records = Object.values(map)
      .filter((r) => canTouch(identity, ownerOf(r), seeAll))
      .sort((a, b) =>
        String(b.updated || "").localeCompare(String(a.updated || "")));
    return json({ ok: true, records, identity });
  }

  if (action === "save") {
    const rec = cleanRecord(body.record);
    if (!rec) return json({ ok: false, error: "bad record" }, 400);
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    const existed = !!map[rec.id];
    if (existed && !canTouch(identity, ownerOf(map[rec.id]), seeAll)) {
      return json({ ok: false, error: "无权修改他人档案" }, 403);
    }
    if (!existed) rec.owner = identity; // 新建：归属服务端写入，不信任前端
    else rec.owner = ownerOf(map[rec.id]); // 更新：保持原归属
    map[rec.id] = rec;
    await env.ABANDONED.put("crm:records", JSON.stringify(map));
    await addLog(env, identity, existed ? "更新档案" : "新建档案", rec.name, rec.id);
    return json({ ok: true, id: rec.id });
  }

  if (action === "del") {
    // 删除 = 移入回收站（7 天内可恢复）
    const id = String(body.id || "").slice(0, 64);
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    if (!map[id]) return json({ ok: false, error: "not found" }, 404);
    if (!canTouch(identity, ownerOf(map[id]), seeAll)) return json({ ok: false, error: "无权操作他人档案" }, 403);
    const rec = map[id];
    delete map[id];
    await env.ABANDONED.put("crm:records", JSON.stringify(map));
    const trash = (await env.ABANDONED.get("crm:trash", "json")) || {};
    trash[id] = { record: rec, deleted_at: new Date().toISOString(), deleted_by: identity };
    await env.ABANDONED.put("crm:trash", JSON.stringify(trash));
    await addLog(env, identity, "移入回收站", rec.name || id, id);
    return json({ ok: true, id });
  }

  // ---- 商机：与档案同套归属规则（成员只见自己，管理员见全部） ----
  if (action === "opp_list") {
    const map = (await env.ABANDONED.get("crm:opps", "json")) || {};
    const opps = Object.values(map)
      .filter((o) => canTouch(identity, ownerOf(o), seeAll))
      .sort((a, b) =>
        (Number(b.amount_num) || 0) - (Number(a.amount_num) || 0) ||
        String(b.updated || "").localeCompare(String(a.updated || "")));
    return json({ ok: true, opps, identity });
  }

  if (action === "opp_save") {
    const opp = cleanOpp(body.opp);
    if (!opp) return json({ ok: false, error: "bad opp" }, 400);
    const map = (await env.ABANDONED.get("crm:opps", "json")) || {};
    const existed = !!map[opp.id];
    if (existed && !canTouch(identity, ownerOf(map[opp.id]), seeAll)) {
      return json({ ok: false, error: "无权修改他人商机" }, 403);
    }
    // 关联档案必须是本人可见的，否则只留名称不留 id，避免拿商机窥探别人的客户
    if (opp.record_id) {
      const recs = (await env.ABANDONED.get("crm:records", "json")) || {};
      const linked = recs[opp.record_id];
      if (!linked || !canTouch(identity, ownerOf(linked), seeAll)) {
        opp.record_id = "";
        opp.customer = "";
      } else {
        opp.customer = String(linked.name || "").slice(0, 120);
      }
    }
    if (!existed) opp.owner = identity;
    else opp.owner = ownerOf(map[opp.id]);
    map[opp.id] = opp;
    await env.ABANDONED.put("crm:opps", JSON.stringify(map));
    await addLog(env, identity, existed ? "更新商机" : "新建商机", opp.name, opp.id);
    return json({ ok: true, id: opp.id });
  }

  if (action === "opp_del") {
    const id = String(body.id || "").slice(0, 64);
    const map = (await env.ABANDONED.get("crm:opps", "json")) || {};
    if (!map[id]) return json({ ok: false, error: "not found" }, 404);
    if (!canTouch(identity, ownerOf(map[id]), seeAll)) return json({ ok: false, error: "无权操作他人商机" }, 403);
    const opp = map[id];
    delete map[id];
    await env.ABANDONED.put("crm:opps", JSON.stringify(map));
    const trash = (await env.ABANDONED.get("crm:trash", "json")) || {};
    trash[id] = { record: opp, kind: "opp", deleted_at: new Date().toISOString(), deleted_by: identity };
    await env.ABANDONED.put("crm:trash", JSON.stringify(trash));
    await addLog(env, identity, "商机移入回收站", opp.name || id, id);
    return json({ ok: true, id });
  }

  if (action === "trash") {
    await purgeTrash(env);
    const trash = (await env.ABANDONED.get("crm:trash", "json")) || {};
    const items = Object.keys(trash)
      .filter((k) => canTouch(identity, ownerOf(trash[k] && trash[k].record), seeAll))
      .map((k) => {
      const t = trash[k];
      return { id: k, name: (t.record || {}).name || "", stage: (t.record || {}).stage || "",
        source: (t.record || {}).source || "", kind: t.kind === "opp" ? "opp" : "rec",
        deleted_at: (t.deleted_at || "").slice(0, 16).replace("T", " "),
        deleted_by: t.deleted_by || "" };
    }).sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at)));
    return json({ ok: true, items });
  }

  if (action === "restore") {
    const id = String(body.id || "").slice(0, 64);
    const trash = (await env.ABANDONED.get("crm:trash", "json")) || {};
    if (!trash[id]) return json({ ok: false, error: "not found" }, 404);
    if (!canTouch(identity, ownerOf(trash[id].record), seeAll)) return json({ ok: false, error: "无权操作他人档案" }, 403);
    const isOpp = trash[id].kind === "opp";
    const map = (await env.ABANDONED.get(isOpp ? "crm:opps" : "crm:records", "json")) || {};
    if (map[id]) return json({ ok: false, error: "id conflict" }, 409);
    const rec = trash[id].record;
    map[id] = rec;
    delete trash[id];
    await env.ABANDONED.put(isOpp ? "crm:opps" : "crm:records", JSON.stringify(map));
    await env.ABANDONED.put("crm:trash", JSON.stringify(trash));
    await addLog(env, identity, isOpp ? "从回收站恢复商机" : "从回收站恢复", rec.name || id, id);
    return json({ ok: true, id });
  }

  if (action === "trash_del") {
    const id = String(body.id || "").slice(0, 64);
    const trash = (await env.ABANDONED.get("crm:trash", "json")) || {};
    if (!trash[id]) return json({ ok: false, error: "not found" }, 404);
    if (!canTouch(identity, ownerOf(trash[id].record), seeAll)) return json({ ok: false, error: "无权操作他人档案" }, 403);
    const rec = trash[id].record || {};
    for (const f of rec.files || []) await env.ABANDONED.delete("crm:file:" + f.id);
    delete trash[id];
    await env.ABANDONED.put("crm:trash", JSON.stringify(trash));
    await addLog(env, identity, "彻底删除", rec.name || id, id);
    return json({ ok: true, id });
  }

  if (action === "file_put") {
    const rid = String(body.record_id || "").slice(0, 64);
    const name = String(body.name || "未命名").slice(0, 120);
    const b64 = String(body.b64 || "");
    if (!b64 || b64.length > MAX_B64) {
      return json({ ok: false, error: "file too large (25MB)" }, 400);
    }
    const fid = crypto.randomUUID();
    await env.ABANDONED.put("crm:file:" + fid, b64);
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    const rec = map[rid];
    if (!rec) return json({ ok: false, error: "record not found" }, 404);
    if (!canTouch(identity, ownerOf(rec), seeAll)) return json({ ok: false, error: "无权操作他人档案" }, 403);
    rec.files = rec.files || [];
    rec.files.push({ id: fid, name, size: Math.round(b64.length * 0.75), at: new Date().toISOString().slice(0, 16).replace("T", " ") });
    map[rid] = rec;
    await env.ABANDONED.put("crm:records", JSON.stringify(map));
    await addLog(env, identity, "上传附件", name, rec.name);
    return json({ ok: true, file_id: fid });
  }

  if (action === "file_get") {
    const fid = String(body.file_id || "").slice(0, 64);
    const b64 = await env.ABANDONED.get("crm:file:" + fid);
    if (!b64) return json({ ok: false, error: "not found" }, 404);
    return json({ ok: true, b64 });
  }

  if (action === "file_del") {
    const rid = String(body.record_id || "").slice(0, 64);
    const fid = String(body.file_id || "").slice(0, 64);
    const map0 = (await env.ABANDONED.get("crm:records", "json")) || {};
    if (map0[rid] && !canTouch(identity, ownerOf(map0[rid]), seeAll)) {
      return json({ ok: false, error: "无权操作他人档案" }, 403);
    }
    await env.ABANDONED.delete("crm:file:" + fid);
    const map = map0;
    const rec = map[rid];
    if (rec && rec.files) {
      const fName = (rec.files.filter((f) => f.id === fid)[0] || {}).name || fid;
      rec.files = rec.files.filter((f) => f.id !== fid);
      map[rid] = rec;
      await env.ABANDONED.put("crm:records", JSON.stringify(map));
      await addLog(env, identity, "删除附件", fName, rec.name);
    }
    return json({ ok: true });
  }

  // ---- 全年营收目标：全员可看，改数限主管理员与子管理员 ----
  if (action === "year_goal") {
    const g = (await env.ABANDONED.get(YEAR_GOAL_KEY, "json")) || YEAR_GOAL_DEFAULT;
    const goal = cleanYearGoal(g) || YEAR_GOAL_DEFAULT;
    return json({ ok: true, goal, done: yearGoalDone(goal.teams), can_edit: seeAll });
  }
  if (action === "year_goal_set") {
    if (!seeAll) return json({ ok: false, error: "仅管理员可修改全年目标" }, 403);
    const goal = cleanYearGoal(body.goal);
    if (!goal) return json({ ok: false, error: "bad goal" }, 400);
    if (!goal.teams.length) return json({ ok: false, error: "至少保留一个组" }, 400);
    await env.ABANDONED.put(YEAR_GOAL_KEY, JSON.stringify(goal));
    await addLog(env, identity, "修改全年目标", String(goal.year),
      "目标 " + goal.target + " · 已完成 " + yearGoalDone(goal.teams));
    return json({ ok: true, goal, done: yearGoalDone(goal.teams), can_edit: true });
  }

  if (action === "log") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const logs = (await env.ABANDONED.get("crm:log", "json")) || [];
    return json({ ok: true, logs: logs.slice(0, 200) });
  }

  // ---- 知识库：scope=all 全员可见 / scope=private 仅自己可见 ----
  if (action === "kb_list") {
    const kb = (await env.ABANDONED.get("crm:kb", "json")) || {};
    const items = Object.values(kb)
      .filter((k) => k.scope === "all" || canTouch(identity, ownerOf(k), seeAll))
      .sort((a, b) => String(b.updated || "").localeCompare(String(a.updated || "")));
    return json({ ok: true, items, identity });
  }

  if (action === "kb_save") {
    const item = cleanKB(body.item);
    if (!item) return json({ ok: false, error: "bad item" }, 400);
    const kb = (await env.ABANDONED.get("crm:kb", "json")) || {};
    const existed = !!kb[item.id];
    if (existed && !canTouch(identity, ownerOf(kb[item.id]), seeAll)) {
      return json({ ok: false, error: "无权修改他人条目" }, 403);
    }
    if (!existed) item.owner = identity;
    else item.owner = ownerOf(kb[item.id]);
    kb[item.id] = item;
    await env.ABANDONED.put("crm:kb", JSON.stringify(kb));
    await addLog(env, identity, existed ? "更新知识" : "新增知识", item.title, item.id);
    return json({ ok: true, id: item.id });
  }

  if (action === "kb_del") {
    const id = String(body.id || "").slice(0, 64);
    const kb = (await env.ABANDONED.get("crm:kb", "json")) || {};
    if (!kb[id]) return json({ ok: false, error: "not found" }, 404);
    if (!canTouch(identity, ownerOf(kb[id]), seeAll)) return json({ ok: false, error: "无权删除他人条目" }, 403);
    const title = kb[id].title || id;
    delete kb[id];
    await env.ABANDONED.put("crm:kb", JSON.stringify(kb));
    await addLog(env, identity, "删除知识", title, id);
    return json({ ok: true, id });
  }

  // ---- 公司云盘：文件内容存 OSS，元数据存 KV crm:drive ----
  if (action === "drive_list") {
    const map = (await env.ABANDONED.get("crm:drive", "json")) || {};
    const files = Object.values(map).sort((a, b) =>
      String(b.at || "").localeCompare(String(a.at || "")));
    return json({ ok: true, files, identity });
  }

  if (action === "drive_upload") {
    const cfg = (await env.ABANDONED.get("crm:ossconfig", "json")) || {};
    if (!cfg.ak) return json({ ok: false, error: "云盘未配置，请联系管理员" }, 503);
    const cat = DRIVE_CATS.indexOf(body.cat) >= 0 ? body.cat : "其他";
    const name = String(body.name || "未命名").slice(0, 120);
    const b64 = String(body.b64 || "");
    if (!b64) return json({ ok: false, error: "empty file" }, 400);
    if (b64.length > DRIVE_MAX_B64) return json({ ok: false, error: "文件超过 30MB，请压缩后上传" }, 413);
    const id = crypto.randomUUID();
    const safeName = name.replace(/[\\\/\s]+/g, "_").slice(0, 60);
    const key = cat + "/" + id + "_" + safeName;
    const bytes = b64ToBytes(b64);
    await ossReq(cfg, "PUT", key, bytes, body.mime || "application/octet-stream");
    const map = (await env.ABANDONED.get("crm:drive", "json")) || {};
    map[id] = {
      id, key, name, cat, size: bytes.length,
      mime: body.mime || "application/octet-stream",
      by: identity, at: new Date().toISOString().slice(0, 16).replace("T", " "),
    };
    await env.ABANDONED.put("crm:drive", JSON.stringify(map));
    await addLog(env, identity, "上传云盘", name, id);
    return json({ ok: true, id });
  }

  // 首选：发一条 3 分钟有效的签名直链，让浏览器自己下载
  if (action === "drive_url") {
    const cfg = (await env.ABANDONED.get("crm:ossconfig", "json")) || {};
    if (!cfg.ak) return json({ ok: false, error: "云盘未配置" }, 503);
    const id = String(body.id || "").slice(0, 64);
    const map = (await env.ABANDONED.get("crm:drive", "json")) || {};
    const f = map[id];
    if (!f) return json({ ok: false, error: "文件不存在" }, 404);
    const url = await ossPresignGet(cfg, f.key, 180, f.name);
    await addLog(env, identity, "下载云盘", f.name, id);
    return json({ ok: true, url, name: f.name, size: f.size, mime: f.mime });
  }

  // 兜底：小文件仍可走 base64（大文件前端会主动避开这条路径）
  if (action === "drive_download") {
    const cfg = (await env.ABANDONED.get("crm:ossconfig", "json")) || {};
    if (!cfg.ak) return json({ ok: false, error: "云盘未配置" }, 503);
    const id = String(body.id || "").slice(0, 64);
    const map = (await env.ABANDONED.get("crm:drive", "json")) || {};
    const f = map[id];
    if (!f) return json({ ok: false, error: "文件不存在" }, 404);
    const res = await ossReq(cfg, "GET", f.key, null, null);
    const buf = new Uint8Array(await res.arrayBuffer());
    return json({ ok: true, b64: bytesToB64(buf), name: f.name, mime: f.mime });
  }

  if (action === "drive_del") {
    const cfg = (await env.ABANDONED.get("crm:ossconfig", "json")) || {};
    if (!cfg.ak) return json({ ok: false, error: "云盘未配置" }, 503);
    const id = String(body.id || "").slice(0, 64);
    const map = (await env.ABANDONED.get("crm:drive", "json")) || {};
    const f = map[id];
    if (!f) return json({ ok: false, error: "文件不存在" }, 404);
    if (!canTouch(identity, f.by, seeAll)) return json({ ok: false, error: "仅上传者或管理员可删除" }, 403);
    await ossReq(cfg, "DELETE", f.key, null, null);
    delete map[id];
    await env.ABANDONED.put("crm:drive", JSON.stringify(map));
    await addLog(env, identity, "删除云盘", f.name, id);
    return json({ ok: true, id });
  }

  return json({ ok: false, error: "unknown action" }, 400);
}
