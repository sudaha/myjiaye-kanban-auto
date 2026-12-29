// 官网核验选型 API（Cloudflare Pages Functions + KV，复用 ABANDONED namespace）
// 设计原则（2026-12-29 用户要求：选型不再限于自有成交库，要去官网逐型号核验）：
//   找/取/判三层分工——本服务负责「取」（真打开官网规格页）与「判」（调 DeepSeek 逐条比对）。
//   DeepSeek 本身不会上网，型号与参数一律来自真实抓取的官网原文，模型只做阅读与比对，
//   严禁凭训练记忆补写参数；抓不到原文的型号直接标「未核验」，不交给模型猜。
// 密钥安全：DeepSeek key 只存服务端 KV（crm:ai_key），永不下发前端；界面只显末四位。
//   设置/检测密钥仅主管理员；核验调用需登录内部协作（x-crm-token），并限速防滥用。
// 鉴权契约与 crm.js 一致：x-crm-token -> crm:tok:<token> -> "admin" | 邮箱。
// KV 键：
//   crm:ai_key        -> DeepSeek API key（仅服务端）
//   crm:ai_meta       -> {tail4, model, base_url, set_at, set_by}（可下发，不含密钥）
//   crm:ai_rl:<id>    -> 限速计数（TTL 1 小时）
const DS_BASE = "https://api.deepseek.com";
const DS_MODEL = "deepseek-chat";
const MAX_MODELS = 4;          // 单次最多核验型号数，控制耗时与 token
const SPEC_CAP = 6000;         // 每个官网页抽取文本上限（字符）
const RL_LIMIT = 20;           // 每身份每小时核验次数上限
const RL_TTL = 3600;

// 官网规格页登记表：只收录已实际抓取验证过的官方页面。
// source_type=official 表示品牌官网；第三方页一律不在此登记，避免冒充官网。
const REGISTRY = [
  { id: "hw-w515", brand: "华为", model: "擎云 W515", cpu: "麒麟990（ARM）",
    url: "https://qingyun.huawei.com/qingyun/desktops/qingyun-w515/specs/", source_type: "official" },
  { id: "hw-w585x", brand: "华为", model: "擎云 W585x", cpu: "（官网未明示架构）",
    url: "https://qingyun.huawei.com/qingyun/desktops/qingyun-w585x/specs/", source_type: "official" },
  { id: "ln-m630z", brand: "联想", model: "开天 M630Z", cpu: "兆芯 KX-U6780A（x86）",
    url: "https://www.lenovo.com.cn/wiki/product-1049016.html", source_type: "official" },
];

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

// 与 crm.js identityOf 同契约（含 admin_epoch 换密作废逻辑）
async function identityOf(env, t) {
  if (!t || typeof t !== "string" || t.length !== 36) return null;
  const v = await env.ABANDONED.get("crm:tok:" + t);
  if (!v) return null;
  const epoch = await env.ABANDONED.get("crm:admin_epoch");
  if (epoch) {
    if (v === "admin@" + epoch) return "admin";
    if (v === "admin" || v === "1" || v.indexOf("admin@") === 0) return null;
    return v;
  }
  return v === "1" ? "admin" : v;
}

async function getKey(env) {
  return (await env.ABANDONED.get("crm:ai_key")) || "";
}

// 把官网 HTML 抽成可读文本：去脚本/样式/标签，压缩空白，截断到 SPEC_CAP。
function htmlToText(html) {
  let t = html.replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  t = t.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6]|td|th)>/gi, "\n");
  t = t.replace(/<[^>]+>/g, " ");
  t = t.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
  t = t.replace(/[ \t\u00a0]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n");
  return t.trim().slice(0, SPEC_CAP);
}

async function fetchSpec(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        "Accept-Language": "zh-CN,zh;q=0.9" },
    });
    if (!r.ok) return { ok: false, error: "官网返回 " + r.status };
    const text = htmlToText(await r.text());
    if (text.length < 80) return { ok: false, error: "官网页正文过短，疑似未渲染" };
    return { ok: true, text };
  } catch (e) {
    return { ok: false, error: "抓取失败：" + (e && e.message ? e.message : "网络错误") };
  } finally {
    clearTimeout(timer);
  }
}

// 出站调用统一超时：无超时的 fetch 一旦挂住会拖到 Cloudflare 上限并返回 HTML 错误页，
// 前端 r.json() 就报「Unexpected token '<'」，真实原因被掩盖（2026-12-29 实测故障）。
function timeoutSignal(ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, done: () => clearTimeout(timer) };
}

// 调 DeepSeek 做条款抽取 + 逐条比对。只喂真实抓取的原文，要求 JSON 输出。
async function deepseekCompare(key, requirement, specs) {
  const sys = "你是采购选型核验助手。你只能依据下方提供的【官网规格原文】判断，严禁使用训练记忆补写任何参数。" +
    "官网原文没有写的参数，一律判 unknown（无法核验），绝不猜测。" +
    "你的任务：1) 从采购需求里抽取结构化技术条款（指标名、比较符、阈值、是否星号项）；" +
    "2) 对每个型号逐条判断 满足/不满足/无法核验，并引用官网原文片段作为证据。" +
    "输出严格 JSON，格式：{\"clauses\":[{\"name\":\"指标\",\"op\":\">=\",\"value\":\"阈值\",\"star\":false}]," +
    "\"models\":[{\"id\":\"型号id\",\"verdicts\":[{\"clause\":\"指标\",\"result\":\"pass|fail|unknown\",\"evidence\":\"官网原文片段\"}]}]," +
    "\"note\":\"一句话总体说明\"}。result 只能是 pass/fail/unknown。";
  const userParts = ["【采购需求】\n" + requirement.slice(0, 4000)];
  specs.forEach((s) => {
    userParts.push("\n【型号 " + s.id + " · " + s.brand + " " + s.model + " · 官网 " + s.url + "】\n" +
      (s.ok ? s.text : "（抓取失败：" + s.error + "，该型号全部条款判 unknown）"));
  });
  const t = timeoutSignal(45000);
  let r;
  try {
    r = await fetch(DS_BASE + "/chat/completions", {
      method: "POST",
      signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify({
        model: DS_MODEL,
        messages: [{ role: "system", content: sys }, { role: "user", content: userParts.join("\n") }],
        temperature: 0,
        response_format: { type: "json_object" },
        max_tokens: 3000,
      }),
    });
  } catch (e) {
    t.done();
    throw new Error((e && e.name === "AbortError")
      ? "大模型比对超时（45 秒），请稍后重试或减少型号数"
      : "调用大模型失败：" + (e && e.message ? e.message : "网络错误"));
  }
  t.done();
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error("DeepSeek 上游返回 " + r.status + (txt ? "：" + txt.slice(0, 200) : ""));
  }
  let data;
  try { data = await r.json(); }
  catch (e) { throw new Error("大模型返回非 JSON（上游可能返回了错误页）"); }
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error("DeepSeek 未返回内容");
  let parsed;
  try { parsed = JSON.parse(content); } catch (e) { throw new Error("DeepSeek 输出非 JSON"); }
  return parsed;
}

export async function onRequestPost(context) {
  const env = context.env;
  let body;
  try { body = await context.request.json(); } catch (e) { return json({ ok: false, error: "bad json" }, 400); }
  const action = body.action;
  const identity = await identityOf(env, context.request.headers.get("x-crm-token"));

  // 密钥状态：登录即可查（只回末四位与模型名，不含密钥）
  if (action === "key_status") {
    if (!identity) return json({ ok: false, error: "forbidden" }, 403);
    const meta = (await env.ABANDONED.get("crm:ai_meta", "json")) || {};
    return json({ ok: true, configured: !!(await getKey(env)), tail4: meta.tail4 || "", model: meta.model || DS_MODEL,
      base_url: meta.base_url || DS_BASE, set_at: meta.set_at || "", registry: REGISTRY.map((m) => ({
        id: m.id, brand: m.brand, model: m.model, cpu: m.cpu, url: m.url, source_type: m.source_type })) });
  }

  // 连通性自检：固定目标、无参数、不带密钥，只回报平台到 DeepSeek 的可达性与上游状态。
  // 用于区分「密钥无效/余额不足」与「Cloudflare 出站不通」；始终 200，避免被平台错误页替换。
  if (action === "net_probe") {
    const t = timeoutSignal(15000);
    const started = Date.now();
    try {
      const r = await fetch(DS_BASE + "/chat/completions", {
        method: "POST", signal: t.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: DS_MODEL, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
      });
      const txt = await r.text().catch(() => "");
      let isJson = false;
      try { JSON.parse(txt); isJson = true; } catch (e) { }
      return json({ ok: true, reachable: true, upstream_status: r.status, ms: Date.now() - started,
        upstream_json: isJson, snippet: txt.slice(0, 160) });
    } catch (e) {
      return json({ ok: true, reachable: false, ms: Date.now() - started,
        error_name: (e && e.name) || "", error: (e && e.message) || "网络错误" });
    } finally {
      t.done();
    }
  }

  // 官网规格页可达性自检：固定取登记表内官网页，不带密钥、不需登录。
  // 用于确认平台能否真抓到官网原文——若被反爬拦截，全部条款会判「无法核验」，
  // 此时谈选型精准度没有意义，必须先暴露出来（2026-12-29）。
  if (action === "spec_probe") {
    const results = await Promise.all(REGISTRY.map(async (m) => {
      const got = await fetchSpec(m.url);
      return { id: m.id, brand: m.brand, model: m.model, url: m.url,
        ok: got.ok, chars: got.ok ? got.text.length : 0, error: got.ok ? "" : got.error,
        head: got.ok ? got.text.slice(0, 80) : "" };
    }));
    return json({ ok: true, results });
  }

  if (!identity) return json({ ok: false, error: "forbidden" }, 403);

  // 设置密钥：仅主管理员
  if (action === "key_set") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const key = String(body.key || "").trim();
    if (key.length < 20) return json({ ok: false, error: "密钥格式不正确（长度不足）" }, 400);
    const base = String(body.base_url || DS_BASE).trim().replace(/\/+$/, "");
    const model = String(body.model || DS_MODEL).trim() || DS_MODEL;
    await env.ABANDONED.put("crm:ai_key", key);
    await env.ABANDONED.put("crm:ai_meta", JSON.stringify({
      tail4: key.slice(-4), model, base_url: base,
      set_at: new Date().toISOString().slice(0, 16).replace("T", " "), set_by: identity,
    }));
    return json({ ok: true, tail4: key.slice(-4), model, base_url: base });
  }

  // 检测密钥：仅主管理员，真调一次 DeepSeek 验证可用性
  if (action === "key_test") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "尚未配置密钥" }, 400);
    const meta = (await env.ABANDONED.get("crm:ai_meta", "json")) || {};
    const t = timeoutSignal(20000);
    try {
      const r = await fetch((meta.base_url || DS_BASE) + "/chat/completions", {
        method: "POST",
        signal: t.signal,
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
        body: JSON.stringify({ model: meta.model || DS_MODEL,
          messages: [{ role: "user", content: "回复 ok" }], max_tokens: 5 }),
      });
      if (!r.ok) {
        // 把上游真实状态与原文片段回传，便于区分密钥无效(401)、余额不足(402)与网络不通
        const txt = await r.text().catch(() => "");
        // 一律用 200 承载业务失败：平台会把 5xx 换成自己的 HTML 错误页，真实原因会被吃掉
        // 只回传密钥长度与前缀特征（不回显密钥本体），用于区分复制不全 / 非官方平台密钥
        const diag = "（已存密钥长度 " + key.length + " 位，" +
          (key.indexOf("sk-") === 0 ? "以 sk- 开头" : "不以 sk- 开头") + "）";
        let hint = "";
        if (r.status === 401) hint = "｜密钥被上游判为无效：①确认完整复制（官方密钥以 sk- 开头）②确认未被删除/重置 ③若密钥来自其他平台（如硅基流动、阿里云百炼），需把接口地址改成该平台地址";
        else if (r.status === 402) hint = "｜密钥有效但账户余额不足，充值后即可使用";
        return json({ ok: false, error: "DeepSeek 返回 " + r.status + (txt ? "：" + txt.slice(0, 160) : "") + diag + hint });
      }
      return json({ ok: true, available: true });
    } catch (e) {
      const msg = (e && e.name === "AbortError")
        ? "调用 DeepSeek 超时（20 秒）：服务器到该接口可能不通，或密钥/接口地址有误"
        : "检测失败：" + (e && e.message ? e.message : "网络错误");
      return json({ ok: false, error: msg });
    } finally {
      t.done();
    }
  }

  // 官网核验：登录即可用，限速防滥用
  if (action === "compare") {
    const requirement = String(body.requirement || "").trim();
    if (requirement.length < 10) return json({ ok: false, error: "请粘贴至少 10 个字的采购需求" }, 400);
    const ids = Array.isArray(body.models) ? body.models.slice(0, MAX_MODELS) : [];
    if (!ids.length) return json({ ok: false, error: "请至少选择一个型号" }, 400);
    const rlKey = "crm:ai_rl:" + identity;
    const used = Number(await env.ABANDONED.get(rlKey)) || 0;
    if (used >= RL_LIMIT) return json({ ok: false, error: "本小时核验次数已达上限（" + RL_LIMIT + " 次），请稍后再试" }, 429);

    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法核验" }, 400);
    const chosen = REGISTRY.filter((m) => ids.indexOf(m.id) >= 0);
    if (!chosen.length) return json({ ok: false, error: "所选型号不在登记表内" }, 400);
    // 并行抓取：串行 4 个页面最坏 48 秒，叠加大模型调用容易撞平台超时上限
    const specs = await Promise.all(chosen.map(async (m) => {
      const got = await fetchSpec(m.url);
      return { id: m.id, brand: m.brand, model: m.model, url: m.url, source_type: m.source_type,
        ok: got.ok, text: got.ok ? got.text : "", error: got.ok ? "" : got.error };
    }));
    let result;
    try { result = await deepseekCompare(key, requirement, specs); }
    catch (e) { return json({ ok: false, error: e && e.message ? e.message : "核验失败" }); }
    await env.ABANDONED.put(rlKey, String(used + 1), { expirationTtl: RL_TTL });
    return json({ ok: true, requirement: requirement.slice(0, 4000), clauses: result.clauses || [],
      models: (result.models || []).map((m) => {
        const reg = REGISTRY.find((x) => x.id === m.id) || {};
        const sp = specs.find((x) => x.id === m.id) || {};
        return { id: m.id, brand: reg.brand || "", model: reg.model || "", url: reg.url || "",
          source_type: reg.source_type || "", fetched: !!sp.ok, fetch_error: sp.error || "",
          verdicts: m.verdicts || [] };
      }),
      note: result.note || "", fetched_at: new Date().toISOString() });
  }

  return json({ ok: false, error: "unknown action" }, 400);
}