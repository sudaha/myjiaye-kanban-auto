// 登录 IP 采集共享模块（下划线目录不参与 Pages 路由，只被 api/*.js import）
// 记录两类登录：
//   gate   = 看板访问密码门（web/index.html，CRM 登录之前，无会话）
//   member = 内部协作成员/管理员登录（api/crm auth，服务端已知身份）
// 只存必要字段：IP、归属地、设备、时间、结果、身份。绝不记录密码或验证码明文。
// KV 键：
//   crm:visits      -> [entry]（最新在前，上限 LIST_MAX）
//   crm:visit_ips   -> {ip: 聚合}（按最近登录排序，上限 IP_MAX）
//   crm:vrl:<ip>    -> 单 IP 每小时写入计数（防刷）
//   crm:vdd:<...>   -> 同 IP 同类型同结果 60 秒去重
const LIST_KEY = "crm:visits";
const IP_KEY = "crm:visit_ips";
const LIST_MAX = 1000;
const IP_MAX = 500;
const RL_LIMIT = 60;        // 单 IP 每小时最多落库条数，挡住暴力试密码刷爆 KV
const RL_TTL = 3600;
// KV 的 expirationTtl 最小 60 秒，写 10 会被拒（线上实测写入抛错、记录全丢），故去重窗口取 60
const DEDUP_TTL = 60;

function pad(n) { return String(n).padStart(2, "0"); }

// 统一按北京时间记录，与用量统计同口径
export function bjNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

function deviceOf(ua) {
  const s = String(ua || "");
  let os = "其他";
  if (/Windows NT 10|Windows NT 11/i.test(s)) os = "Windows";
  else if (/Windows/i.test(s)) os = "Windows";
  else if (/iPhone|iPad|iPod/i.test(s)) os = "iOS";
  else if (/Mac OS X/i.test(s)) os = "macOS";
  else if (/Android/i.test(s)) os = "Android";
  else if (/Linux/i.test(s)) os = "Linux";
  let br = "其他浏览器";
  if (/MicroMessenger/i.test(s)) br = "微信内置";
  else if (/DingTalk/i.test(s)) br = "钉钉内置";
  else if (/Edg\//i.test(s)) br = "Edge";
  else if (/OPR\/|Opera/i.test(s)) br = "Opera";
  else if (/Firefox\//i.test(s)) br = "Firefox";
  else if (/Chrome\//i.test(s)) br = "Chrome";
  else if (/Safari\//i.test(s)) br = "Safari";
  return { os, br, label: os + " · " + br };
}

function hostPathOf(u) {
  // referer 只留主机与路径，去掉 query：URL 里可能带 token 之类敏感参数
  try { const x = new URL(u); return (x.host + x.pathname).slice(0, 160); } catch (e) { return ""; }
}

function clean(s, n) { return String(s == null ? "" : s).slice(0, n); }

export async function recordVisit(env, request, info) {
  try {
    const h = request.headers;
    const ip = clean(h.get("cf-connecting-ip") ||
      (h.get("x-forwarded-for") || "").split(",")[0].trim() || "", 64);
    if (!ip) return { ok: false, skipped: "no_ip" };
    const cf = request.cf || {};
    const ua = clean(h.get("user-agent"), 300);
    const dev = deviceOf(ua);
    const kind = info.kind === "member" ? "member" : "gate";
    const ok = info.ok === true;
    const dedupKey = "crm:vdd:" + kind + ":" + (ok ? "1" : "0") + ":" + ip;
    if (await env.ABANDONED.get(dedupKey)) return { ok: true, skipped: "dedup" };
    await env.ABANDONED.put(dedupKey, "1", { expirationTtl: DEDUP_TTL });
    const rk = "crm:vrl:" + ip;
    const n = (Number(await env.ABANDONED.get(rk)) || 0) + 1;
    if (n > RL_LIMIT) return { ok: true, skipped: "rate" };
    if (n === 1) await env.ABANDONED.put(rk, "1", { expirationTtl: RL_TTL });
    else await env.ABANDONED.put(rk, String(n), { expirationTtl: RL_TTL });

    const entry = {
      at: bjNow(),
      kind,
      ok,
      ip,
      who: clean(info.who, 80),
      name: clean(info.name, 40),
      note: clean(info.note, 40),
      country: clean(cf.country, 8),
    };
    // 只有 Cloudflare 实际给出的地理字段才记录，取不到就留空，绝不猜
    if (cf.city) entry.city = clean(cf.city, 60);
    if (cf.region) entry.region = clean(cf.region, 60);
    entry.device = dev.label;
    entry.ua = ua;
    entry.ref = hostPathOf(h.get("referer"));
    if (info.path) entry.path = clean(info.path, 120);

    const list = (await env.ABANDONED.get(LIST_KEY, "json")) || [];
    const arr = Array.isArray(list) ? list : [];
    arr.unshift(entry);
    await env.ABANDONED.put(LIST_KEY, JSON.stringify(arr.slice(0, LIST_MAX)));

    const map = (await env.ABANDONED.get(IP_KEY, "json")) || {};
    const prev = map[ip] || {};
    const who = Array.isArray(prev.who) ? prev.who : [];
    if (entry.who && who.indexOf(entry.who) < 0) who.push(entry.who);
    const names = Array.isArray(prev.names) ? prev.names : [];
    if (entry.name && names.indexOf(entry.name) < 0) { names.push(entry.name); }
    const agg = {
      ip,
      first: prev.first || entry.at,
      last: entry.at,
      hits: (Number(prev.hits) || 0) + 1,
      ok: (Number(prev.ok) || 0) + (ok ? 1 : 0),
      fail: (Number(prev.fail) || 0) + (ok ? 0 : 1),
      country: entry.country || prev.country || "",
    };
    if (entry.city) agg.city = entry.city;
    else if (prev.city) agg.city = prev.city;
    if (entry.region) agg.region = entry.region;
    if (names.length) agg.names = names.slice(0, 8);
    if (who.length) agg.who = who.slice(0, 8);
    agg.device = entry.device;
    agg.ref = entry.ref;
    map[ip] = agg;
    const ips = Object.values(map);
    // 超出上限时淘汰最久未登录的 IP，保证活跃 IP 不被挤掉
    if (ips.length > IP_MAX) {
      ips.sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
      const keep = new Set(ips.slice(0, IP_MAX).map((x) => x.ip));
      Object.keys(map).forEach((k) => { if (!keep.has(k)) delete map[k]; });
    }
    await env.ABANDONED.put(IP_KEY, JSON.stringify(map));
    return { ok: true };
  } catch (e) {
    // 采集失败绝不能影响登录：登录门与成员登录都走这里。
    // 但必须留痕，否则接口只回 recorded:true 却什么都没存（线上踩过）。
    console.error("recordVisit failed", (e && e.message) || e);
    return { ok: false, error: (e && e.message) || "record failed" };
  }
}

// 汇总统计口径：明细上限 1000 条，故统计为「最近 1000 次登录」口径，不是全站历史累计
export async function readVisits(env) {
  const list = (await env.ABANDONED.get(LIST_KEY, "json")) || [];
  const arr = Array.isArray(list) ? list : [];
  const map = (await env.ABANDONED.get(IP_KEY, "json")) || {};
  const today = bjNow().slice(0, 10);
  let ok = 0, fail = 0, gate = 0, member = 0;
  const daySet = new Set(), todaySet = new Set();
  for (const e of arr) {
    if (e.ok) ok++; else fail++;
    if (e.kind === "member") member++; else gate++;
    if (String(e.at || "").slice(0, 10) === today) { daySet.add(e.ip); }
  }
  const ips = Object.values(map).sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
  for (const x of ips) if (String(x.last || "").slice(0, 10) === today) todaySet.add(x.ip);
  return {
    visits: arr.slice(0, 300),
    ips: ips.slice(0, 200),
    summary: {
      total: arr.length, total_ok: ok, total_fail: fail,
      gate, member,
      ip_count: ips.length,
      today: daySet.size, today_ok: arr.filter((e) => e.ok && String(e.at || "").slice(0, 10) === today).length,
      today_fail: arr.filter((e) => e.ok === false && String(e.at || "").slice(0, 10) === today).length,
    },
  };
}