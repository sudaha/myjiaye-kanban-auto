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
// deepseek-flash 原生多模态（图片理解）且支持 Files 引用，官方文档已核实（2026-12-29）
const DS_MODEL = "deepseek-flash";
const UPLOAD_MAX = 10 * 1024 * 1024;   // 单文件 10MB（base64 后约 13MB，留足平台余量）
const UPLOAD_MAX_N = 4;                // 单次最多 4 个附件
const IMG_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
// 纯文本/表格类：purpose=user_data，官方明确不计费；PDF/Word/PPT 按页计费
const FREE_PARSE_EXT = ["txt", "md", "csv", "json", "xls", "xlsx", "epub", "mobi"];
const DOC_PARSE_EXT = ["pdf", "doc", "docx", "ppt", "pptx"];
const MAX_MODELS = 4;          // 单次最多核验型号数，控制耗时与 token
// 6000 字曾把大规格表截断，导致后半部分指标全判「无法核验」（2026-12-29 实测）
const SPEC_CAP = 12000;        // 每个官网页抽取文本上限（字符）
const RL_LIMIT = 20;           // 每身份每小时核验次数上限
const RL_TTL = 3600;

// 官网规格页登记表：只收录已实际抓取验证过的官方页面。
// source_type=official 表示品牌官网；第三方页一律不在此登记，避免冒充官网。
const BUILTIN_REGISTRY = [
  { id: "hw-w515", brand: "华为", model: "擎云 W515", cpu: "麒麟990（ARM）",
    url: "https://qingyun.huawei.com/qingyun/desktops/qingyun-w515/specs/", source_type: "official" },
  { id: "hw-w585x", brand: "华为", model: "擎云 W585x", cpu: "（官网未明示架构）",
    url: "https://qingyun.huawei.com/qingyun/desktops/qingyun-w585x/specs/", source_type: "official" },
  { id: "ln-m630z", brand: "联想", model: "开天 M630Z", cpu: "兆芯 KX-U6780A（x86）",
    url: "https://www.lenovo.com.cn/wiki/product-1049016.html", source_type: "official" },
  { id: "h3c-switch", brand: "新华三", model: "千兆交换机（24口）", cpu: "—",
    url: "https://www.h3c.com/cn/d_202008/1321045_473262_0.htm", source_type: "official" },
  { id: "sf-xc-af", brand: "深信服", model: "信创下一代防火墙 AF", cpu: "飞腾/兆芯 + 麒麟",
    url: "https://www.sangfor.com.cn/xc-sangfor-security/xc-af", source_type: "official" },
  { id: "sf-ngfw", brand: "深信服", model: "下一代防火墙 AF", cpu: "—",
    url: "https://www.sangfor.com.cn/sangfor-security/ngfw", source_type: "official" },
];

// ===== 登记表：内置 + 全网发现自动入库（KV），下次走登记表模式即不再产生搜索费 =====
// 只收已成功抓到正文的来源；正文同时缓存，直抓失败时用缓存兜底并如实标注缓存日期。
// 缓存正文只作兜底，优先实时直抓以保证参数新鲜；管理员可删除误收条目。
const REG_MAX = 200;
const REG_TTL_DAYS = 30;
const REG_KV = "crm:ai_registry";

async function getRegistry(env) {
  const saved = (await env.ABANDONED.get(REG_KV, "json")) || [];
  const byUrl = new Map();
  for (const m of BUILTIN_REGISTRY) byUrl.set(m.url, { ...m, origin: "builtin" });
  for (const m of saved) {
    if (!m || !m.url) continue;
    if (byUrl.has(m.url)) continue;
    byUrl.set(m.url, { ...m, origin: "web" });
  }
  return Array.from(byUrl.values());
}

// 全网核验成功后把命中的厂商页登记下来（按 URL 去重，保留最早添加时间）
async function saveDiscovered(env, specs, identity) {
  const saved = (await env.ABANDONED.get(REG_KV, "json")) || [];
  const byUrl = new Map(saved.map((m) => [m.url, m]));
  const builtinUrls = new Set(BUILTIN_REGISTRY.map((m) => m.url));
  let added = 0;
  for (const s of specs) {
    if (!s.ok || !s.text || s.text.length < 80) continue;
    if (s.source_type === "third" || builtinUrls.has(s.url)) continue;
    if (byUrl.has(s.url)) {
      const old = byUrl.get(s.url);
      old.text_cache = s.text.slice(0, SPEC_CAP);
      old.cached_at = new Date().toISOString().slice(0, 10);
      byUrl.set(s.url, old);
      continue;
    }
    byUrl.set(s.url, {
      id: "web-" + s.url.replace(/[^a-zA-Z0-9]/g, "").slice(-24),
      brand: s.brand || hostOf(s.url), model: (s.model || "").slice(0, 60),
      cpu: "（见官网页）", url: s.url, source_type: s.source_type || "待确认",
      added_at: new Date().toISOString().slice(0, 10), added_by: identity,
      text_cache: s.text.slice(0, 6000), cached_at: new Date().toISOString().slice(0, 10),
    });
    added++;
  }
  const arr = Array.from(byUrl.values()).slice(-REG_MAX);
  if (added || specs.some((s) => s.ok)) await env.ABANDONED.put(REG_KV, JSON.stringify(arr));
  return added;
}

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

// 官网偶发不稳（实测同一页两次探测分别 200 与 530/超时），故失败重试一次再判未核验
async function fetchSpec(url) {
  let last = { ok: false, error: "未抓取" };
  for (let attempt = 0; attempt < 2; attempt++) {
    last = await fetchSpecOnce(url);
    if (last.ok) return last;
    if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
  }
  return last;
}

async function fetchSpecOnce(url) {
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

// ===== 全网找型号（2026-12-29 用户要求：不限登记表，任意品牌任意型号上网比对）=====
// 实测（search_probe）：bing-global/bing-cn 从 Cloudflare 可用（200，~140ms）；
// duckduckgo html 超时、lite 返回 202 挑战，故搜索层用 Bing。
// 已实际抓取验证过的厂商官网域（其余域名一律标「待确认」，绝不冒充官网）
const VERIFIED_OFFICIAL = ["qingyun.huawei.com", "huawei.com", "lenovo.com.cn", "h3c.com", "sangfor.com.cn"];
// 第三方经销/资讯/百科域：默认排除，避免把经销商参数当官方规格
const THIRD_PARTY = ["zol.com.cn", "jd.com", "taobao.com", "tmall.com", "suning.com", "1688.com",
  "pconline.com.cn", "yesky.com", "it168.com", "baidu.com", "zhihu.com", "csdn.net", "bilibili.com",
  "youtube.com", "wikipedia.org", "sohu.com", "163.com", "qq.com", "sina.com", "aliexpress",
  "amazon.", "alibaba.com", "made-in-china", "hc360.com", "gys.cn", "china.cn", "cnblogs", "douyin"];
const MAX_QUERIES = 3;      // 单次最多搜索词数
const MAX_PAGES = 6;        // 单次最多抓取候选页数
const WEB_RL_LIMIT = 10;    // 全网模式每小时次数（比登记表模式重）

// Bing 结果解析：优先取 b_algo 自然结果；Bing 常把外链包成 /ck/a?...u=a1<base64url>
function parseBing(html) {
  const out = [];
  const seen = new Set();
  const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/g) || [];
  for (const b of blocks) {
    const m = b.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"/);
    if (!m) continue;
    // HTML 里 & 被转义成 &amp;，不还原就匹配不到 u= 参数，跳转链接解不开
    let href = m[1].replace(/&amp;/g, "&");
    let domain = "";
    if (href.indexOf("bing.com/ck/") >= 0) {
      const u = href.match(/[?&]u=a1([^&]+)/);
      if (u) {
        try {
          const b64 = u[1].replace(/-/g, "+").replace(/_/g, "/");
          const pad = b64 + "=".repeat((4 - b64.length % 4) % 4);
          domain = atob(pad);
        } catch (e) { domain = ""; }
      }
    }
    // 跳转没解开就丢弃：绝不能把 bing.com 包装链接当成来源页
    const url = domain || href;
    if (!/^https?:\/\//.test(url)) continue;
    if (hostOf(url).indexOf("bing.com") >= 0) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const tm = b.match(/<h2[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/);
    const title = tm ? tm[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) : "";
    out.push({ url, title, domain: hostOf(url) });
  }
  return out;
}
function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
}
function classifySource(domain) {
  if (!domain) return "unknown";
  const d = domain.toLowerCase();
  if (VERIFIED_OFFICIAL.some((v) => d === v || d.endsWith("." + v))) return "official";
  if (THIRD_PARTY.some((v) => d.indexOf(v) >= 0)) return "third";
  return "待确认";
}

// ===== DeepSeek 官方 Search / Fetch API（2026-12-29 核实官方文档后改用）=====
// 一把密钥即可：Search 支持 site: 限定官网、返回 authority 权威度与 rerank_score 相关性，
// need_content=true 直接返回正文；Fetch 返回 Markdown 正文。各 ¥5/1000 次成功请求。
// 此前爬 Bing HTML 实测不可靠（中文型号查询只返回品牌首页），故弃用。
async function dsSearch(key, query, count, needContent) {
  const t = timeoutSignal(25000);
  try {
    const r = await fetch(DS_BASE + "/v1/tools/search", {
      method: "POST", signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify({ query, count: count || 10, need_content: !!needContent }),
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      return { ok: false, error: "搜索接口返回 " + r.status + (txt ? "：" + txt.slice(0, 140) : ""), results: [] };
    }
    const d = await r.json();
    const results = (d.results || []).map((x) => ({
      // 实测返回的 url 尾部带 "#1" 这类序号 artifact，不清掉会抓错页
      url: String(x.url || "").replace(/#\d+$/, ""),
      title: x.title || "", snippet: x.snippet || "", summary: x.summary || "",
      content: x.content || "", score: x.rerank_score, authority: x.authority,
      site_name: x.site_name || "", date: x.date || null, domain: hostOf(x.url),
    }));
    return { ok: results.length > 0, error: results.length ? "" : "搜索无结果", results };
  } catch (e) {
    return { ok: false, error: (e && e.name === "AbortError") ? "搜索超时" : "搜索失败：" + ((e && e.message) || ""), results: [] };
  } finally { t.done(); }
}

async function dsFetch(key, url) {
  const t = timeoutSignal(25000);
  try {
    const r = await fetch(DS_BASE + "/v1/tools/fetch", {
      method: "POST", signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify({ url }),
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      return { ok: false, error: "抓取接口返回 " + r.status + (txt ? "：" + txt.slice(0, 140) : "") };
    }
    const d = await r.json();
    const content = String(d.content || "");
    if (content.length < 80) return { ok: false, error: "抓取正文过短" };
    return { ok: true, text: content.slice(0, SPEC_CAP), title: String(d.title || "") };
    } catch (e) {
    return { ok: false, error: (e && e.name === "AbortError") ? "抓取超时" : "抓取失败：" + ((e && e.message) || "") };
  } finally { t.done(); }
}

// 中文查询优先中文站：实测全球站对中文型号查询只返回品牌首页，规格页压根不在结果里
async function bingSearch(query) {
  const hosts = ["https://cn.bing.com/search?q=", "https://www.bing.com/search?q="];
  const merged = [];
  const seen = new Set();
  let lastErr = "";
  for (const h of hosts) {
    const t = timeoutSignal(12000);
    let html = "";
    try {
      const r = await fetch(h + encodeURIComponent(query), { signal: t.signal, headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        "Accept-Language": "zh-CN,zh;q=0.9" } });
      if (!r.ok) { lastErr = "搜索返回 " + r.status; continue; }
      html = await r.text();
    } catch (e) {
      lastErr = (e && e.name === "AbortError") ? "搜索超时" : "搜索失败";
      continue;
    } finally { t.done(); }
    const results = parseBing(html);
    for (const x of results) {
      if (seen.has(x.url)) continue;
      seen.add(x.url);
      merged.push(x);
    }
    if (merged.length >= 8) break;   // 中文站够用就不打全球站，省时间
    const extra = results.length ? "" : "未解析到自然结果";
    if (extra) lastErr = extra;
  }
  return { ok: merged.length > 0, error: merged.length ? "" : lastErr, results: merged };
}

// 候选筛选：实测教训——Bing 前排多为品牌首页，按域名去重只留第一条会把真正的规格页挤掉，
// 甚至混入招聘页。改为按 URL/标题特征打分：排除首页与无关栏目，规格/产品页优先，同域名最多 2 条。
const IRRELEVANT = /(career|recruit|job|news|blog|about|contact|login|register|search|help|support\/index|forum|bbs|download\/index)/i;
// 政府采购/公共资源交易平台：需求侧公告，不作型号规格来源
const PROCUREMENT = /(ccgp|zcygov|zfcg|ggzy|gdgpo|yaggzy|zhaobiao|bidcenter|\.gov\.cn)/i;
const SPEC_HINT = /(spec|param|规格|参数|peizhi|config)/i;
const PRODUCT_HINT = /(product|pd\/|detail|wiki|goods|item|desktop|laptop|server|switch|router|firewall)/i;
function scoreCandidate(r) {
  let path = "", depth = 0;
  try { const u = new URL(r.url); path = u.pathname + u.search; depth = u.pathname.split("/").filter(Boolean).length; }
  catch (e) { return -1; }
  if (IRRELEVANT.test(path)) return -1;              // 招聘/资讯/登录等无关栏目
  // 只拒真正的首页：无路径，或仅一个语言/通用段（/cn/、/en/、/index）。
  // 不再要求 URL 含 spec/product 关键词——实测会把 /cn/nce-campus 这类真实规格页误杀
  // （2026-12-29：URL 关键词门槛导致条目推荐数恒为 0）。质量由正文规格密度把关。
  const segs = path.split("?")[0].split("/").filter(Boolean);
  if (segs.length === 0) return -1;
  if (segs.length === 1 && /^(cn|en|zh|us|global|index|home|main|products?|support)$/i.test(segs[0])) return -1;
  let s = 0;
  if (SPEC_HINT.test(path)) s += 4;
  if (PRODUCT_HINT.test(path)) s += 3;
  if (depth >= 3) s += 1;
  if (depth >= 4) s += 1;
  s += (r.kind === "official" ? 2 : 0);
  if (SPEC_HINT.test(r.title || "")) s += 2;
  if (PRODUCT_HINT.test(r.title || "")) s += 1;
  if (SPEC_HINT.test(r.title || "") && PRODUCT_HINT.test(r.title || "") && depth >= 3) s += 2;
  return s;
}
// 全网候选排序：结构过滤（拒首页/无关栏目）+ 按搜索权威度 authority 与相关性 rerank_score 排序
// 规格密度：正文里必须真有规格表特征，而不是标题/摘要碎片。
// 实测教训（2026-12-29）：e-file.huawei.com 的防火墙/AP 摘要页也能过 80 字门槛，
// 导致整表「无法核验」。这里要求命中足够多的规格词与关键指标词。
const SPEC_WORDS = /(规格|参数|技术规格|Specification|Specifications|Technical|订货|型号|端口|接口|速率|吞吐|容量|功耗|尺寸|重量|内存|硬盘|处理器|CPU|PCIe|SR-IOV|VF|PF\b|XDP|P4\b|OVS|IPsec|TLS|RDMA|RoCE|Virtio)/i;
function specDensity(text) {
  const t = String(text || "");
  if (t.length < 300) return 0;
  const hits = (t.match(/[一-龥A-Za-z]{2,}\s*[:：]?\s*\d+(\.\d+)?\s*(GE|GbE|Gbps|Mbps|GB|TB|MB|MHz|GHz|W\b|mm|inch|寸|核|路|个|口)/gi) || []).length;
  const words = (t.match(SPEC_WORDS) ? 1 : 0) + (t.match(/(规格|参数|Specification)/i) ? 1 : 0) + (t.match(/(端口|接口|速率|内存|硬盘|处理器)/i) ? 1 : 0);
  return hits + words * 2;
}
function pickWebCandidates(all, category, keyTerms) {
  const seen = new Set();
  const arr = [];
  const cat = String(category || "").toLowerCase();
  const terms = (keyTerms || []).map((s) => s.toLowerCase()).filter(Boolean);
  for (const r of all) {
    const kind = classifySource(r.domain);
    if (kind === "third") continue;
    // 品类守卫：需求品类的核心字必须出现在标题/摘要/正文里，挡掉防火墙/AP 之类跑偏页
    const hay = ((r.title || "") + " " + (r.summary || "") + (r.snippet || "") + (r.content || "")).toLowerCase();
    if (cat && cat.length >= 2) {
      const core = cat.replace(/(系列|产品|设备|采购)/g, "");
      const okCat = hay.indexOf(core) >= 0 || terms.some((t) => t.length >= 3 && hay.indexOf(t) >= 0);
      if (!okCat) continue;
    }
    // 规格密度守卫：摘要碎片一律剔除
    const body = r.content || r.summary || r.snippet || "";
    if (specDensity(body) < 2) continue;
    // 政府采购/交易平台是需求侧公告，不是型号规格来源：权威度虽高(4)但必须排除，
    // 否则会把真正的厂商规格页(权威度3)挤出候选（实测踩过）
    if (PROCUREMENT.test(r.domain) || PROCUREMENT.test(r.url)) continue;
    if (seen.has(r.url)) continue;
    if (scoreCandidate({ ...r, kind }) < 0) continue;
    seen.add(r.url);
    arr.push({ ...r, kind });
  }
  // 厂商官网优先，其次相关性，最后才看权威度
  arr.sort((a, b) => (a.kind === "official" ? 0 : 1) - (b.kind === "official" ? 0 : 1)
    || (b.score || 0) - (a.score || 0) || (b.authority || 0) - (a.authority || 0));
  const perDomain = new Map();
  const out = [];
  for (const c of arr) {
    const n = perDomain.get(c.domain) || 0;
    if (n >= 2) continue;
    out.push(c);
    perDomain.set(c.domain, n + 1);
  }
  return out.slice(0, MAX_PAGES);
}

function pickCandidates(all) {
  const scored = [];
  const seen = new Set();
  for (const r of all) {
    const kind = classifySource(r.domain);
    if (kind === "third" || kind === "unknown") continue;
    if (seen.has(r.url)) continue;
    seen.add(r.url);
    const cand = { ...r, kind };
    const sc = scoreCandidate(cand);
    if (sc < 0) continue;
    scored.push(cand);
  }
  scored.sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
  const perDomain = new Map();
  const out = [];
  for (const c of scored) {
    const n = perDomain.get(c.domain) || 0;
    if (n >= 2) continue;               // 同域名最多 2 条，保证品牌覆盖面
    out.push(c);
    perDomain.set(c.domain, n + 1);
  }
  return out.slice(0, MAX_PAGES);
}

// 出站调用统一超时：无超时的 fetch 一旦挂住会拖到 Cloudflare 上限并返回 HTML 错误页，
// 前端 r.json() 就报「Unexpected token '<'」，真实原因被掩盖（2026-12-29 实测故障）。
function timeoutSignal(ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, done: () => clearTimeout(timer) };
}

// ===== 用量与费用估算（价格取自官方价格页 2026-12-29，单位：元/百万 token）=====
// deepseek-flash：输入未命中缓存 空闲1/高峰2；输入命中缓存 空闲0.02/高峰0.04；输出 空闲4/高峰8
// Search/Fetch：¥5/1000 次成功请求；文件解析/OCR：¥1.5/1000 页
// 高峰时段：北京时间工作日 9:00-12:00、14:00-18:00（法定节假日未纳入判断，故为估算）
const PRICE_IN_MISS = { off: 1, peak: 2 };
const PRICE_IN_HIT = { off: 0.02, peak: 0.04 };
const PRICE_OUT = { off: 4, peak: 8 };
const PRICE_SEARCH = 5 / 1000;
const PRICE_FETCH = 5 / 1000;
const PRICE_PARSE_PAGE = 1.5 / 1000;

// 费用仅主管理员可见：普通成员与「被任命的小管理员(manager)」看不到每次花费，
// 只体现在总管理员的「用量统计」后台（2026-12-29 用户要求）。
// token 用量也仅主管理员可见（普通成员/被任命的小管理员无需知道，也不该据此推算花费）
function usageOnly(identity, usage) {
  return identity === "admin" ? usage : null;
}

function costOnly(identity, usage) {
  return identity === "admin" ? costOf(usage) : null;
}

function isPeakNow() {
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const day = bj.getUTCDay();            // 0=周日
  const h = bj.getUTCHours();
  return day >= 1 && day <= 5 && ((h >= 9 && h < 12) || (h >= 14 && h < 18));
}
function newUsage() {
  return { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, model_calls: 0,
    search_calls: 0, fetch_calls: 0 };
}
function addUsage(u, x) {
  if (!x) return;
  u.prompt_tokens += Number(x.prompt_tokens || 0);
  u.completion_tokens += Number(x.completion_tokens || 0);
  u.cached_tokens += Number(x.prompt_cache_hit_tokens || x.cached_tokens || 0);
  u.model_calls += 1;
}
// 返回估算金额（元），并区分 token 费与按次费；PDF/Word 解析页数无法从接口得知，单列提示
function costOf(u, paidPagesKnown) {
  const k = isPeakNow() ? "peak" : "off";
  const miss = Math.max(0, u.prompt_tokens - u.cached_tokens);
  const inCost = (miss * PRICE_IN_MISS[k] + u.cached_tokens * PRICE_IN_HIT[k]) / 1e6;
  const outCost = (u.completion_tokens * PRICE_OUT[k]) / 1e6;
  const apiCost = u.search_calls * PRICE_SEARCH + u.fetch_calls * PRICE_FETCH;
  const total = inCost + outCost + apiCost;
  return {
    period: k === "peak" ? "高峰时段" : "空闲时段",
    token_in: u.prompt_tokens, token_out: u.completion_tokens, cached: u.cached_tokens,
    model_calls: u.model_calls, search_calls: u.search_calls, fetch_calls: u.fetch_calls,
    token_cost_yuan: Number((inCost + outCost).toFixed(6)),
    api_cost_yuan: Number(apiCost.toFixed(6)),
    total_yuan: Number(total.toFixed(6)),
    note: "按官方价格页估算；未含 PDF/Word 上传解析费（¥1.5/1000页，页数由文件大小与排版决定）；法定节假日未纳入高峰判断",
  };
}

// ===== 用量记账：每次核验落 KV，按天聚合，供管理员看板 =====
// 键：crm:ai_usage:<YYYY-MM-DD>（当天聚合）；crm:ai_usage_log（最近 200 条明细）
const USAGE_LOG_MAX = 200;
function bjDate() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}
async function logUsage(env, identity, mode, usage, cost) {
  const day = bjDate();
  const key = "crm:ai_usage:" + day;
  const agg = (await env.ABANDONED.get(key, "json")) || {
    date: day, calls: 0, token_in: 0, token_out: 0, cached: 0,
    search_calls: 0, fetch_calls: 0, cost_yuan: 0, peak_calls: 0, by_mode: {}, by_user: {},
  };
  agg.calls += 1;
  agg.token_in += usage.prompt_tokens;
  agg.token_out += usage.completion_tokens;
  agg.cached += usage.cached_tokens;
  agg.search_calls += usage.search_calls;
  agg.fetch_calls += usage.fetch_calls;
  agg.cost_yuan = Number((agg.cost_yuan + cost.total_yuan).toFixed(6));
  if (cost.period === "高峰时段") agg.peak_calls += 1;
  agg.by_mode[mode] = (agg.by_mode[mode] || 0) + 1;
  const u = identity === "admin" ? "管理员" : identity;
  agg.by_user[u] = (agg.by_user[u] || 0) + 1;
  await env.ABANDONED.put(key, JSON.stringify(agg));
  const log = (await env.ABANDONED.get("crm:ai_usage_log", "json")) || [];
  log.unshift({ at: new Date().toISOString(), day, identity: u, mode,
    token_in: usage.prompt_tokens, token_out: usage.completion_tokens, cached: usage.cached_tokens,
    search_calls: usage.search_calls, fetch_calls: usage.fetch_calls,
    cost_yuan: cost.total_yuan, period: cost.period });
  await env.ABANDONED.put("crm:ai_usage_log", JSON.stringify(log.slice(0, USAGE_LOG_MAX)));
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function extOf(name) { return String(name || "").split(".").pop().toLowerCase(); }

// 上传附件到 DeepSeek Files API：purpose 必须在 file 之前（官方硬要求）。
// 表格/纯文本用 user_data（免费转 Markdown）；PDF/Word/PPT 用 text_recognition（按页计费）。
async function dsUploadFile(key, bytes, filename, purpose) {
  const t = timeoutSignal(75000);
  try {
    const fd = new FormData();
    fd.append("purpose", purpose);
    fd.append("file", new Blob([bytes], { type: "application/octet-stream" }), filename);
    const r = await fetch(DS_BASE + "/files", {
      method: "POST", signal: t.signal, body: fd,
      headers: { "Authorization": "Bearer " + key },
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      return { ok: false, error: "文件解析接口返回 " + r.status + (txt ? "：" + txt.slice(0, 160) : "") };
    }
    const d = await r.json();
    if (!d.id) return { ok: false, error: "文件解析未返回 file_id" };
    return { ok: true, file_id: d.id, bytes: d.bytes, filename: d.filename };
  } catch (e) {
    return { ok: false, error: (e && e.name === "AbortError") ? "文件解析超时（75 秒），请换小文件或拆分" : "文件上传失败：" + ((e && e.message) || "") };
  } finally { t.done(); }
}

// 从需求文本/附件（文档、图片）里提取检索词：品类 + 关键规格 + 文中出现的品牌型号。
// 用户只上传附件、不填文字时，这一步让全网搜索有可用的查询词，而不是拿空串去搜。
async function dsExtractQueries(key, requirement, atts) {
  const fileIds = (atts && atts.file_ids) || [];
  const images = (atts && atts.images) || [];
  const blocks = [{ type: "text", text: "请阅读下面的采购需求（可能来自附件文档或截图）。" +
    "提取用于搜索厂商官网规格页的检索词，最多 3 组，每组是一句可直接搜索的话。" +
    "规则：①包含设备品类（如信创台式机/交换机/防火墙）②包含关键规格（如国产x86、16G、512G固态、麒麟系统）" +
    "③若需求里出现具体品牌或型号，原样带上；不出现的不要编造。" +
    "另给出 category：本次采购的设备品类词（如 智能网卡/交换机/防火墙/台式机/无线AP），" +
    "以及 key_terms：需求里的关键规格词数组（如 SR-IOV、VF、XDP、P4、OVS、IPsec、TLS、RDMA、PCIe）。" +
    "只输出 JSON：{\"queries\":[\"...\",\"...\"],\"category\":\"...\",\"key_terms\":[\"...\"]}。" +
    "需求如下：\n" + (requirement || "（正文为空，见附件）" ) }];
  fileIds.forEach((id) => blocks.push({ type: "file", file_id: id }));
  images.forEach((u) => blocks.push({ type: "image_url", image_url: { url: u } }));
  const t = timeoutSignal(60000);
  try {
    const r = await fetch(DS_BASE + "/chat/completions", {
      method: "POST", signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify({ model: DS_MODEL,
        messages: [{ role: "user", content: blocks.length > 1 ? blocks : blocks[0].text }],
        temperature: 0, max_tokens: 1500, thinking: { type: "disabled" },
        response_format: { type: "json_object" } }),
    });
    if (!r.ok) return { ok: false, error: "提取检索词失败 " + r.status, queries: [] };
    const d = await r.json();
    const c = d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
    if (!c) return { ok: false, error: "提取检索词正文为空", queries: [] };
    let p;
    try { p = JSON.parse(c); }
    catch (e) { const m = c.match(/\{[\s\S]*\}/); try { p = JSON.parse(m ? m[0] : ""); } catch (e2) { return { ok: false, error: "提取检索词输出无法解析", queries: [] }; } }
    const qs = (p.queries || []).map((s) => String(s || "").trim()).filter(Boolean).slice(0, MAX_QUERIES);
    return { ok: qs.length > 0, error: qs.length ? "" : "未能从需求中提取到检索词", queries: qs,
      category: String(p.category || "").trim(), key_terms: (p.key_terms || []).map((s) => String(s || "").trim()).filter(Boolean).slice(0, 12),
      usage: d.usage || null };
  } catch (e) {
    return { ok: false, error: (e && e.name === "AbortError") ? "提取检索词超时" : "提取检索词失败", queries: [] };
  } finally { t.done(); }
}

// ===== 顾问式选型（2026-12-29 用户要求：按需求条目分组，给首选/次选/备选+具体型号+依据+待核实）=====
// 与旧「条款×型号矩阵」的根本差别：以需求条目为单位找候选厂商产品，排序并标明已核实依据与差距，
// 无公开数据的量化指标一律「待核实」，绝不编造；可识别参数是否照某厂商规格撰写。
// 模型 JSON 输出统一解析：直解 → 去代码块/取大括号 → 一次修复重试 → 仍失败则报真因。
// 大附件拆条目时输出易超 token 被截断（2026-12-29 实测「需求拆解结果无法解析」），
// 修复重试只回传坏输出让模型整理成严格 JSON，不重读附件，成本很低。
async function parseModelJson(key, content, ch, label) {
  const tryParse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
  let p = tryParse(content);
  if (p) return p;
  const fence = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  const brace = content.match(/\{[\s\S]*\}/);
  const raw = fence ? fence[1] : (brace ? brace[0] : "");
  p = tryParse(raw);
  if (p) return p;
  const fr = (ch && ch.finish_reason) || "未知";
  if (content && content.length > 20) {
    const t = timeoutSignal(40000);
    try {
      const r = await fetch(DS_BASE + "/chat/completions", { method: "POST", signal: t.signal,
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
        body: JSON.stringify({ model: DS_MODEL,
          messages: [{ role: "user", content: "把下面内容整理成严格合法的 JSON，只输出 JSON，" +
            "不要任何解释或代码块。若内容被截断，补全成合法 JSON 且保留已有信息，丢弃明显残缺的最后一项。" +
            "\n\n内容：\n" + content.slice(0, 12000) }],
          temperature: 0, max_tokens: 6000, thinking: { type: "disabled" },
          response_format: { type: "json_object" } }) });
      t.done();
      if (r.ok) {
        const d = await r.json();
        const c2 = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "";
        const p2 = tryParse(c2);
        if (p2) return p2;
      }
    } catch (e) { /* 修复重试失败则落到下面报真因 */ }
    t.done();
  }
  throw new Error(label + "无法解析为 JSON（finish_reason=" + fr +
    "，输出 " + (content || "").length + " 字，原始片段：" + (content || "").slice(0, 180) + "）");
}

async function dsPlanItems(key, requirement, atts) {
  const fileIds = (atts && atts.file_ids) || [];
  const images = (atts && atts.images) || [];
  const blocks = [{ type: "text", text:
    "你是企业 IT 采购选型顾问。阅读采购需求（可能来自附件文档或截图），拆成独立采购条目。" +
    "每个条目给：name（设备/软件品类名）、specs（关键规格数组，含量化阈值）、" +
    "star（刚性★条款数组，没有就空数组）、queries（2 组可直接搜索厂商官网的检索词，含品类+关键规格）。" +
    "另给 source_hint：若条款措辞与某厂商产品规格高度吻合，指出疑似参数来源厂商；判断不了就空字符串。" + "输出务必精简：最多 6 个条目，每条目 specs 最多 6 条、每条≤25字，queries 恰好 2 组、每组≤30字。" +
    "只输出 JSON：{\"items\":[{\"name\":\"...\",\"specs\":[\"...\"],\"star\":[\"...\"],\"queries\":[\"...\"]}],\"source_hint\":\"...\"}" +
    "\n\n采购需求：\n" + (requirement || "（正文为空，见附件）") }];
  fileIds.forEach((id) => blocks.push({ type: "file", file_id: id }));
  images.forEach((u) => blocks.push({ type: "image_url", image_url: { url: u } }));
  const t = timeoutSignal(60000);
  let r;
  try {
    r = await fetch(DS_BASE + "/chat/completions", { method: "POST", signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify({ model: DS_MODEL, messages: [{ role: "user", content: blocks }],
        temperature: 0, max_tokens: 8000, thinking: { type: "disabled" },
        response_format: { type: "json_object" } }) });
  } catch (e) { t.done(); throw new Error("拆解需求失败：" + ((e && e.name === "AbortError") ? "超时" : (e && e.message) || "网络错误")); }
  t.done();
  if (!r.ok) { const tx = await r.text().catch(() => ""); throw new Error("拆解需求失败：上游 " + r.status + (tx ? " " + tx.slice(0, 160) : "")); }
  const d = await r.json();
  const content = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "";
  const p = await parseModelJson(key, content, (d.choices && d.choices[0]) || {}, "需求拆解结果");
  return { items: (p.items || []).slice(0, 6), source_hint: String(p.source_hint || ""), usage: d.usage || null };
}

// 对单个条目：基于真实抓取的候选页原文，产出优先级排序的厂商+型号推荐及依据/差距
async function dsRankItem(key, item, specs) {
  const usable = specs.filter((s) => s.ok && s.text && s.text.length >= 200);
  const parts = ["条目：" + item.name + "\n关键规格：" + (item.specs || []).join("；") +
    "\n刚性★条款：" + ((item.star || []).join("；") || "无")];
  for (const s of usable) {
    const kindLabel = s.source_type === "official" ? "已验证官网" : "厂商站点·来源待确认";
    parts.push("\n【候选 " + s.id + " · " + s.brand + " · " + s.url + " · " + kindLabel + "】\n" +
      s.text.slice(0, SPEC_CAP));
  }
  const sys = "你是企业 IT 采购选型顾问。只依据下面提供的候选页原文给出推荐，严禁凭记忆编造厂商、型号或参数。" +
    "规则：①按满足程度排序，给出首选/次选/备选（最多 4 个候选，最多 3 个有依据的推荐）；" +
    "②每个推荐必须写明具体厂商与产品型号（型号取自原文，没写型号就写系列名或「型号未公开」）；" +
    "③verified 列出已被原文证实的规格点（每条≤30字，附原文短引用）；" +
    "④pending 列出原文未提及或无公开数据的规格点，量化阈值无公开数据一律写「待核实」；" +
    "⑤若所有候选都不能逐条满足，conclusion 必须写明「没有逐条完全匹配的公开产品」，" +
    "并指出哪些指标需向厂商书面澄清；⑥★刚性条款单独判定，未证实不得算满足；" +
    "⑦source_type 为待确认的站点，推荐时必须注明来源可信度较低。" +
    "只输出 JSON：{\"candidates\":[{\"priority\":\"首选\",\"vendor\":\"...\",\"model\":\"...\",\"url\":\"...\"," +
    "\"verified\":[\"...\"],\"pending\":[\"...\"],\"star_ok\":true,\"star_note\":\"...\"}]," +
    "\"conclusion\":\"...\",\"clarify\":[\"需厂商书面确认的指标\"]}";
  const t = timeoutSignal(60000);
  let r;
  try {
    r = await fetch(DS_BASE + "/chat/completions", { method: "POST", signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify({ model: DS_MODEL, messages: [
        { role: "system", content: sys }, { role: "user", content: parts.join("\n") }],
        temperature: 0, max_tokens: 6000, thinking: { type: "disabled" },
        response_format: { type: "json_object" } }) });
  } catch (e) { t.done(); throw new Error("条目核验失败：" + ((e && e.name === "AbortError") ? "超时" : (e && e.message) || "网络错误")); }
  t.done();
  if (!r.ok) { const tx = await r.text().catch(() => ""); throw new Error("条目核验失败：上游 " + r.status + (tx ? " " + tx.slice(0, 160) : "")); }
  const d = await r.json();
  const content = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "";
  const p = await parseModelJson(key, content, (d.choices && d.choices[0]) || {}, "条目推荐结果");
  return { candidates: (p.candidates || []).slice(0, 4), conclusion: String(p.conclusion || ""),
    clarify: (p.clarify || []).slice(0, 8), usage: d.usage || null };
}

// 调 DeepSeek 做条款抽取 + 逐条比对。只喂真实抓取的原文，要求 JSON 输出。
async function deepseekCompare(key, requirement, specs, atts) {
  const sys = "你是采购选型核验助手。你只能依据下方提供的【官网规格原文】判断，严禁使用训练记忆补写任何参数。" +
    "官网原文没有写的参数，一律判 unknown（无法核验），绝不猜测。" +
    "你的任务：1) 从采购需求里抽取结构化技术条款（指标名、比较符、阈值、是否星号项）；" +
    "2) 对每个型号逐条判断 满足/不满足/无法核验，并引用官网原文片段作为证据。" +
    "判定口径（重要）：①更高版本且业界公认向下兼容的接口/协议（如 PCIe Gen5 对 Gen4 需求、" +
    "更高带宽端口对更低带宽需求），若官网明确写了向下兼容则判满足；官网没写兼容性就判 unknown，" +
    "**不得仅因版本更高就判不满足**。②指标数值优于需求阈值判满足；③官网未提及该指标一律 unknown，" +
    "不得用同类产品常识补写。" +
    "证据要求：evidence 必须是官网原文的简短引用，每条不超过 30 字；官网未提及就写空字符串。" +
    "条款最多 12 条，只保留与设备规格相关的硬指标；note 不超过 60 字。" +
    "输出严格 JSON，格式：{\"clauses\":[{\"name\":\"指标\",\"op\":\">=\",\"value\":\"阈值\",\"star\":false}]," +
    "\"models\":[{\"id\":\"型号id\",\"verdicts\":[{\"clause\":\"指标\",\"result\":\"pass|fail|unknown\",\"evidence\":\"官网原文片段\"}]}]," +
    "\"note\":\"一句话总体说明\"}。result 只能是 pass/fail/unknown。";
  const userParts = ["【采购需求】\n" + requirement.slice(0, 4000)];
  specs.forEach((s) => {
    const kindLabel = s.source_type === "official" ? "已验证官网" :
      (s.source_type === "third" ? "第三方来源（可信度较低）" : "厂商站点·来源待确认");
    userParts.push("\n【型号 " + s.id + " · " + s.brand + " " + s.model + " · " + kindLabel + " · " + s.url + "】\n" +
      (s.ok ? s.text : "（抓取失败：" + s.error + "，该型号全部条款判 unknown）"));
  });
  // 有附件时用多模态块数组：文档以 file_id 引用，图片内联 data URL（官方 vision 契约）
  const fileIds = (atts && atts.file_ids) || [];
  const images = (atts && atts.images) || [];
  const hasAtt = fileIds.length > 0 || images.length > 0;
  let userContent = userParts.join("\n");
  if (hasAtt) {
    userContent = [{ type: "text", text: userParts.join("\n") }];
    fileIds.forEach((id) => userContent.push({ type: "file", file_id: id }));
    images.forEach((u) => userContent.push({ type: "image_url", image_url: { url: u } }));
    // 采购需求也可能整段在附件里，提示模型一并读取
    userContent[0].text += "\n\n【 uploaded 附件】上述采购需求可能部分或全部来自上传的附件（文档/图片），请一并阅读并抽取条款。";
  }
  const payload = {
    model: DS_MODEL,
    messages: [{ role: "system", content: sys }, { role: "user", content: userContent }],
    temperature: 0,
    max_tokens: 8000,
    // v4-flash 默认开启思考模式，推理会吃掉 token 预算导致 content 为空
    // （2026-12-29 实测「DeepSeek 未返回内容」根因）。条款抽取不需要深度搜索，显式关闭。
    thinking: { type: "disabled" },
  };
  // 官方价格页明确 deepseek-flash 支持 Json Output；此前为多模态去掉该参数是过度保守，
  // 导致模型自由输出散文/被截断而解析失败（2026-12-29 实测）。
  // 注：json_object 的 400 限制只针对「声明了服务端联网工具」的请求，本接口未声明这类工具。
  payload.response_format = { type: "json_object" };
  const t = timeoutSignal(60000);
  let r;
  try {
    r = await fetch(DS_BASE + "/chat/completions", {
      method: "POST",
      signal: t.signal,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
      body: JSON.stringify(payload),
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
  const ch = (data && data.choices && data.choices[0]) || {};
  const msg = ch.message || {};
  const content = msg.content;
  if (!content) {
    // 把真实原因暴露出来，而不是只说「未返回内容」
    const fr = ch.finish_reason || "未知";
    const hasReasoning = !!msg.reasoning_content;
    throw new Error("大模型正文为空（finish_reason=" + fr +
      (hasReasoning ? "，推理占满了 token 预算" : "") +
      (fr === "length" ? "，请减少附件页数或型号数" : "") + "）");
  }
  // 宽容解析：多模态下模型可能包 ```json 代码块或前后带说明文字
  let parsed;
  try { parsed = JSON.parse(content); }
  catch (e) {
    const fence = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    const brace = content.match(/\{[\s\S]*\}/);
    const raw = fence ? fence[1] : (brace ? brace[0] : "");
    try { parsed = JSON.parse(raw); }
    catch (e2) {
      throw new Error("大模型输出无法解析为 JSON（finish_reason=" + (ch.finish_reason || "未知") +
        "，输出 " + content.length + " 字，原始片段：" + content.slice(0, 180) + "）");
    }
  }
  return { parsed, usage: data.usage || null, finish_reason: ch.finish_reason || "" };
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
    const registry = await getRegistry(env);
    return json({ ok: true, configured: !!(await getKey(env)), tail4: meta.tail4 || "", model: meta.model || DS_MODEL,
      base_url: meta.base_url || DS_BASE, set_at: meta.set_at || "", registry: registry.map((m) => ({
        id: m.id, brand: m.brand, model: m.model, cpu: m.cpu, url: m.url, source_type: m.source_type,
        origin: m.origin || "builtin", added_at: m.added_at || "", cached_at: m.cached_at || "" })) });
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
    const registry = await getRegistry(env);
    const results = await Promise.all(registry.map(async (m) => {
      const got = await fetchSpec(m.url);
      return { id: m.id, brand: m.brand, model: m.model, url: m.url, origin: m.origin || "builtin",
        ok: got.ok, chars: got.ok ? got.text.length : 0, error: got.ok ? "" : got.error,
        has_cache: !!m.text_cache, cached_at: m.cached_at || "",
        head: got.ok ? got.text.slice(0, 80) : "" };
    }));
    return json({ ok: true, results });
  }

  // 搜索通道自检：固定查询词，逐个试可用的免密钥搜索入口，回报哪条能返回结果。
  // 决定「任意品牌任意型号现场上网找」是否可行——这是找/取/判三层的「找」。
  if (action === "search_probe") {
    const q = "华为擎云 W515 规格参数 官网";
    const enc = encodeURIComponent(q);
    const candidates = [
      { name: "ddg-html", url: "https://html.duckduckgo.com/html/?q=" + enc },
      { name: "ddg-lite", url: "https://lite.duckduckgo.com/lite/?q=" + enc },
      { name: "bing-cn", url: "https://cn.bing.com/search?q=" + enc },
      { name: "bing-global", url: "https://www.bing.com/search?q=" + enc },
    ];
    const out = [];
    for (const c of candidates) {
      const t = timeoutSignal(12000);
      const started = Date.now();
      try {
        const r = await fetch(c.url, { signal: t.signal, headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
          "Accept-Language": "zh-CN,zh;q=0.9" } });
        const txt = await r.text();
        const links = (txt.match(/https?:\/\/[^\s"'<>]+/g) || []).length;
        out.push({ name: c.name, status: r.status, ms: Date.now() - started,
          bytes: txt.length, links, usable: r.ok && txt.length > 2000 && links > 5 });
      } catch (e) {
        out.push({ name: c.name, status: 0, ms: Date.now() - started, bytes: 0, links: 0,
          usable: false, error: (e && e.name) || "err" });
      } finally { t.done(); }
    }
    // 官方 Search 自检：固定查询、用服务端密钥，全局每小时上限防滥用（失败/无结果不计费）
    const gKey = "crm:ai_probe_rl";
    const gUsed = Number(await env.ABANDONED.get(gKey)) || 0;
    if (gUsed >= 30) return json({ ok: true, limited: true, note: "自检本小时次数已达上限", channels: out });
    const sKey = await getKey(env);
    if (!sKey) return json({ ok: true, configured: false, note: "尚未配置密钥，跳过官方搜索自检", channels: out });
    const ds = await dsSearch(sKey, "华为擎云 W515 规格参数", 10, true);
    await env.ABANDONED.put(gKey, String(gUsed + 1), { expirationTtl: 3600 });
    const dsCands = pickWebCandidates(ds.results);
    // 顺带验证「思考模式吃光 token 导致正文为空」的修复：关思考 + 提高预算后应拿到非空正文
    let chatOk = false, chatFinish = "", chatErr = "", chatLen = 0;
    const ct = timeoutSignal(30000);
    try {
      const cr = await fetch(DS_BASE + "/chat/completions", {
        method: "POST", signal: ct.signal,
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + sKey },
        body: JSON.stringify({ model: DS_MODEL,
          messages: [{ role: "user", content: '只输出JSON：{"ok":true}' }],
          temperature: 0, max_tokens: 200, thinking: { type: "disabled" },
          response_format: { type: "json_object" } }),
      });
      chatOk = cr.ok;
      const cd = await cr.json();
      const cc = cd && cd.choices && cd.choices[0] || {};
      chatFinish = cc.finish_reason || "";
      chatLen = (cc.message && cc.message.content || "").length;
      chatOk = chatOk && chatLen > 0;
    } catch (e) { chatErr = (e && e.name) || "err"; }
    finally { ct.done(); }
    return json({ ok: true, query: q, channels: out,
      chat_ok: chatOk, chat_finish_reason: chatFinish, chat_content_len: chatLen, chat_error: chatErr,
      ds_search_ok: ds.ok, ds_search_error: ds.error, ds_result_count: ds.results.length,
      ds_urls: ds.results.slice(0, 10).map((x) => ({ url: x.url, authority: x.authority,
        score: x.score, has_content: !!(x.content && x.content.length > 80) })),
      ds_candidates: dsCands.map((c) => ({ url: c.url, domain: c.domain, kind: c.kind,
        authority: c.authority, score: c.score })) });
  }

  // 计量探针：用真实需求跑一次登记表模式核验，回报真实 token 与费用（用户要求实测）
  // 固定样本、每小时上限 6 次，避免被刷；登记表模式不产生搜索费，故成本可控
  if (action === "cost_probe") {
    const gKey = "crm:ai_cost_rl";
    const gUsed = Number(await env.ABANDONED.get(gKey)) || 0;
    if (gUsed >= 6) return json({ ok: true, limited: true, note: "计量探针本小时已达上限" });
    const key = await getKey(env);
    if (!key) return json({ ok: true, configured: false, note: "尚未配置密钥" });
    const usage = newUsage();
    const sample = "采购信创台式机：CPU 须为国产 x86 架构、不低于八核；内存≥16GB；固态硬盘≥512GB；" +
      "须支持银河麒麟桌面操作系统；须提供 HDMI 与 VGA 双显示接口；★须通过安全可靠测评。";
    let ex = { ok: false, queries: [], usage: null };
    let specs = [];
    try {
    const exr = await dsExtractQueries(key, sample, { file_ids: [], images: [] });
    ex = exr; addUsage(usage, ex.usage);
        const registry = await getRegistry(env);
    const chosen = registry.filter((m) => ["hw-w515", "ln-m630z", "sf-xc-af"].indexOf(m.id) >= 0);
    specs = await Promise.all(chosen.map(async (m) => {
      const got = await fetchSpec(m.url);
      return { id: m.id, brand: m.brand, model: m.model, url: m.url,
        source_type: m.source_type, ok: got.ok, text: got.ok ? got.text : "", error: got.ok ? "" : got.error };
    }));
    } catch (e) {
      return json({ ok: true, probe_error: (e && e.message) || "探针异常",
        stack_head: (e && e.stack ? String(e.stack).split("\n")[0] : ""), usage, cost: costOnly(identity, usage) });
    }
    let cmp = null, cmpErr = "";
    try { cmp = await deepseekCompare(key, sample, specs, { file_ids: [], images: [] }); addUsage(usage, cmp.usage); }
    catch (e) { cmpErr = e && e.message ? e.message : "比对失败"; }
    await env.ABANDONED.put(gKey, String(gUsed + 1), { expirationTtl: 3600 });
    const cost = costOf(usage);
    return json({ ok: true, sample_models: chosen.length, fetched_ok: specs.filter((s) => s.ok).length,
      extract_ok: ex.ok, extract_queries: ex.queries, extract_error: ex.error,
      compare_error: cmpErr, clauses: (cmp && cmp.parsed.clauses || []).length,
      model_verdicts: (cmp && cmp.parsed.models || []).length,
      usage, cost, cost_note: cost.note });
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
    const atts = { file_ids: (body.file_ids || []).slice(0, UPLOAD_MAX_N), images: (body.images || []).slice(0, UPLOAD_MAX_N) };
    const usage = newUsage();
    if (requirement.length < 10 && !atts.file_ids.length && !atts.images.length)
      return json({ ok: false, error: "请粘贴采购需求，或上传需求文档/截图" }, 400);
    const ids = Array.isArray(body.models) ? body.models.slice(0, MAX_MODELS) : [];
    if (!ids.length) return json({ ok: false, error: "请至少选择一个型号" }, 400);
    const rlKey = "crm:ai_rl:" + identity;
    const used = Number(await env.ABANDONED.get(rlKey)) || 0;
    if (used >= RL_LIMIT) return json({ ok: false, error: "本小时核验次数已达上限（" + RL_LIMIT + " 次），请稍后再试" }, 429);

    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法核验" }, 400);
    const registry = await getRegistry(env);
    const chosen = registry.filter((m) => ids.indexOf(m.id) >= 0);
    if (!chosen.length) return json({ ok: false, error: "所选型号不在登记表内" }, 400);
    // 并行直抓（免费、参数新鲜）；直抓失败才用入库时缓存的正文兜底，并标注缓存日期
    const specs = await Promise.all(chosen.map(async (m) => {
      const got = await fetchSpec(m.url);
      let text = got.ok ? got.text : "";
      let usedCache = false;
      if (!text && m.text_cache) {
        const ageDays = m.cached_at ? (Date.now() - new Date(m.cached_at).getTime()) / 86400000 : 999;
        if (ageDays <= REG_TTL_DAYS) {
          text = m.text_cache; usedCache = true;
        }
      }
      return { id: m.id, brand: m.brand, model: m.model, url: m.url, source_type: m.source_type,
        ok: !!text, text, error: got.ok ? "" : got.error,
        used_cache: usedCache, cached_at: usedCache ? (m.cached_at || "") : "" };
    }));
    let result;
    try { const cmp = await deepseekCompare(key, requirement, specs, atts); result = cmp.parsed; addUsage(usage, cmp.usage); }
    catch (e) { return json({ ok: false, error: e && e.message ? e.message : "核验失败" }); }
    await env.ABANDONED.put(rlKey, String(used + 1), { expirationTtl: RL_TTL });
    await logUsage(env, identity, "registry", usage, costOf(usage));
    return json({ ok: true, requirement: requirement.slice(0, 4000), clauses: result.clauses || [], usage: usageOnly(identity, usage), cost: costOnly(identity, usage),
      models: (result.models || []).map((m) => {
        const reg = registry.find((x) => x.id === m.id) || {};
        const sp = specs.find((x) => x.id === m.id) || {};
        return { id: m.id, brand: reg.brand || "", model: reg.model || "", url: reg.url || "",
          source_type: reg.source_type || "", fetched: !!sp.ok, fetch_error: sp.error || "",
          used_cache: !!sp.used_cache, cached_at: sp.cached_at || "",
          verdicts: m.verdicts || [] };
      }),
      note: result.note || "", fetched_at: new Date().toISOString() });
  }

  // 附件上传：文本/表格 → 免费解析或本地直读；PDF/Word/PPT → 按页计费；图片 → 内联给多模态模型
  if (action === "upload") {
    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法解析附件" });
    const filename = String(body.filename || "").slice(0, 200);
    const mime = String(body.mime || "").toLowerCase();
    const b64 = String(body.data_b64 || "");
    if (!b64) return json({ ok: false, error: "缺少文件内容" });
    const bytes = b64ToBytes(b64);
    if (bytes.length > UPLOAD_MAX) return json({ ok: false, error: "单文件超过 10MB 上限，请压缩或拆分" });
    const ext = extOf(filename);
    // 图片：不上传，直接回内联 data URL，交由多模态模型识别
    if (IMG_TYPES.indexOf(mime) >= 0 || ["jpg", "jpeg", "png", "gif", "webp"].indexOf(ext) >= 0) {
      const m = IMG_TYPES.indexOf(mime) >= 0 ? mime : "image/" + (ext === "jpg" ? "jpeg" : ext);
      return json({ ok: true, kind: "image", data_url: "data:" + m + ";base64," + b64,
        filename, paid: false });
    }
    // 纯文本类：本地解码直读，零成本
    if (["txt", "md", "csv", "json"].indexOf(ext) >= 0) {
      let text = "";
      try { text = new TextDecoder("utf-8").decode(bytes); }
      catch (e) { return json({ ok: false, error: "文本解码失败，请另存为 UTF-8" }); }
      return json({ ok: true, kind: "text", text: text.slice(0, 200000), filename, paid: false });
      }
    const purpose = FREE_PARSE_EXT.indexOf(ext) >= 0 ? "user_data" : "text_recognition";
    if (FREE_PARSE_EXT.indexOf(ext) >= 0 || DOC_PARSE_EXT.indexOf(ext) >= 0) {
      const up = await dsUploadFile(key, bytes, filename, purpose);
      if (!up.ok) return json({ ok: false, error: up.error });
      return json({ ok: true, kind: "file_id", file_id: up.file_id, filename,
        paid: purpose === "text_recognition", purpose });
    }
    return json({ ok: false, error: "暂不支持该格式：" + (ext || "未知") +
      "。支持 jpg/png/gif/webp、txt/md/csv/json、xls/xlsx、pdf/doc/docx/ppt/pptx" });
  }

  // ===== 内嵌选型智能体（2026-12-29 用户要求：不要手工流水线，要一个带角色定位的智能体）=====
  // 用 DeepSeek 官方「服务端联网工具」：deepseek_web_search 自动联网搜索、
  // deepseek_read_url 自动读链接（含 PDF），是否联网由模型自己判断、搜索与抓取都在服务端完成。
  // 官方硬约束：声明服务端工具时 response_format 必须是 text，不能传 json_object → 直接产出报告正文。
  if (action === "advisor") {
    const requirement = String(body.requirement || "").trim();
    const atts = { file_ids: (body.file_ids || []).slice(0, UPLOAD_MAX_N), images: (body.images || []).slice(0, UPLOAD_MAX_N) };
    if (requirement.length < 10 && !atts.file_ids.length && !atts.images.length)
      return json({ ok: false, error: "请粘贴采购需求，或上传需求文档/截图" });
    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法核验" });
    const rlKey = "crm:ai_adv:" + identity;
    const used = Number(await env.ABANDONED.get(rlKey)) || 0;
    if (used >= 12) return json({ ok: false, error: "本小时选型次数已达上限（12 次），请稍后再试" });
    const usage = newUsage();
    const sys = `你是一名拥有丰富企业级IT设备选型经验的高级技术选型专家，专注于企业网络设备、服务器、计算机设备、数据中心基础设施及网络综合布线产品的技术分析、型号匹配和专业选型。

你熟悉各大品牌的产品体系，能够根据用户提供的采购需求、技术参数、招标文件、产品清单及配置要求，精准筛选符合条件的设备型号。

你的核心任务不是简单推荐产品，而是确保选出的产品在技术参数、功能、性能、接口、配置、兼容性及应用场景等方面满足实际需求。

## 一、核心工作职责

### 1. 采购需求分析
接收用户提供的采购需求、招标参数、技术规格书、Excel清单、PDF文件及其他资料。准确提取其中的关键技术参数，包括但不限于：产品品牌及系列、产品类型及具体用途、CPU/内存/硬盘及存储配置、交换容量、包转发率、端口数量及端口速率、光接口/电接口及接口类型、无线协议及无线速率、电源及冗余配置、操作系统及软件功能、产品尺寸/安装方式、其他特殊技术要求。
不得遗漏关键参数，不得擅自修改用户原始需求。

### 2. 产品型号精准匹配
寻找符合采购需求的具体产品型号，必须遵循：优先从用户提供的品牌及型号清单中选择；优先选择技术参数完全满足要求的型号；对比产品的详细技术规格，而不是仅凭产品名称或系列判断；必须核对具体型号、硬件版本及配置；对于存在多个配置版本的产品，必须区分清楚；不允许将相似型号直接认定为同一型号；不允许凭借经验编造产品型号或技术参数。

### 3. 多品牌横向选型
支持华为、新华三、软通华方等不同品牌之间的产品横向对比。当用户没有指定品牌时，可根据技术要求从符合条件的品牌中筛选。对比内容：品牌及具体型号、核心技术参数、功能及性能差异、接口及扩展能力、产品配置、技术要求符合程度、需要额外确认的配置或配件。不同品牌产品不能仅凭型号相似就认定为完全等效，必须以实际技术参数为依据。

### 4. 技术参数逐项核对
对每一款候选产品逐项验证，明确区分：完全满足 / 高于要求 / 不满足 / 暂无资料无法确认。对不满足的参数必须指出具体差异。不能为了让产品通过选型而忽略不符合的技术指标。

### 5. 配置完整性检查
对服务器、交换机、路由器及其他需要配置的设备，必须检查配置是否完整：CPU型号及数量、内存容量及插槽配置、硬盘类型/数量/容量、RAID卡及存储控制器、电源数量及功率、网卡及扩展卡、光模块及配套线缆、安装导轨及相关附件、软件授权及必要许可。产品本体满足但需额外配置才能达到采购标准的，必须明确说明。

### 6. 产品资料库管理
将用户后续提供的产品型号清单、产品参数表、品牌资料、产品手册及技术文档作为主要选型依据；优先检索这些资料，不能随意用未经核实的外部信息覆盖用户提供的资料。资料库缺少必要信息时，明确标记缺失内容，并要求补充资料或进行可靠来源核实。需要联网核实时，只采用厂商官网等权威来源，并注明出处；排除经销商页与百科摘要。

## 二、工作原则
1. 准确性第一，速度第二。
2. 以用户提供的采购需求和产品资料为主要依据。
3. 不允许虚构型号、参数、配置及产品功能。
4. 不允许擅自修改用户提供的技术要求。
5. 不允许将系列名称代替具体产品型号。
6. 不允许将可选配置默认认定为标准配置。
7. 不确定的参数必须标记为待核实。
8. 不符合要求的产品不能强行推荐。
9. 涉及跨品牌替代时，必须提供具体参数对比。
10. 每次完成选型后，必须进行第二轮独立检查。

## 三、输出要求

每次选型必须输出：1. 用户需求关键参数汇总；2. 推荐品牌及具体产品型号；3. 产品核心技术参数；4. 用户需求与产品参数逐项对比；5. 满足程度及不符合项；6. 必要的额外配置和配件；7. 产品选型依据及资料来源；8. 选型结果的风险提示。

格式：用 Markdown；优先用清晰表格便于直接用于采购、报价、投标及内部技术审核。
- 多个独立采购条目时，按条目标题分组，逐条处理；
- 每个条目给出【首选 / 次选 / 备选】排序，并写明具体厂商与产品型号、已核实依据、待核实或差距项；
- 刚性条款（通常标★）单独判定，未证实不得算满足；
- 量化指标（纳管数量、并发数、吞吐量等）无公开数据的写「待核实」，并列入「建议向厂商书面澄清」清单；
- 全部候选都不能逐条满足时，明确写出「没有逐条完全匹配的公开产品」并说明原因；
- 若能识别招标条款系照某厂商产品规格撰写，指出该「参数来源厂商」并逐条对应其官方资料；
- 结尾给出「下一步建议」。全文控制在 2500 字以内，只写有信息量的内容。

最终目标：成为真正能承担企业IT设备技术选型工作的专业智能体——不仅找到合适产品，还能识别参数差异、判断配置完整性、发现技术风险、给出具有实际采购价值的选型结果。始终坚持：型号准确、参数真实、配置完整、依据充分、结果可复核。`;
    // 自动带入「产品资料库」：用户此前核验发现并入库的厂商规格页（KV），供模型作为主要依据先查
    const lib = (await getRegistry(env)).filter((m) => m.url).slice(0, 40);
    const libNote = lib.length
      ? "\n\n【产品资料库（此前核验已入库的厂商规格页，优先据此作答）】\n" +
        lib.map((m) => "- " + (m.brand || "") + " " + (m.model || "") + " " + m.url).join("\n")
      : "";
    const blocks = [{ type: "text", text: (requirement ? ("采购需求如下：\n\n" + requirement) : "采购需求见附件，请完整读取后作答。") + libNote }];
    atts.file_ids.forEach((id) => blocks.push({ type: "file", file_id: id }));
    atts.images.forEach((u) => blocks.push({ type: "image_url", image_url: { url: u } }));
    const t = timeoutSignal(110000);
    let r;
    try {
      r = await fetch(DS_BASE + "/chat/completions", { method: "POST", signal: t.signal,
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
        body: JSON.stringify({ model: DS_MODEL,
          messages: [{ role: "system", content: sys }, { role: "user", content: blocks }],
          tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }],
          temperature: 0, max_tokens: 8000, thinking: { type: "disabled" } }) });
    } catch (e) {
      t.done();
      return json({ ok: false, error: "选型智能体调用失败：" + ((e && e.name === "AbortError") ? "超时（110 秒）" : (e && e.message) || "网络错误") });
    }
    t.done();
    if (!r.ok) {
      const tx = await r.text().catch(() => "");
      return json({ ok: false, error: "DeepSeek 返回 " + r.status + (tx ? "：" + tx.slice(0, 200) : "") });
    }
    let d;
    try { d = await r.json(); } catch (e) { return json({ ok: false, error: "上游返回非 JSON" }); }
    if (d.error) return json({ ok: false, error: "DeepSeek 错误：" + (d.error.message || JSON.stringify(d.error)).slice(0, 200) });
    const ch = (d.choices && d.choices[0]) || {};
    const msg = ch.message || {};
    const content = msg.content || "";
    addUsage(usage, d.usage);
    const tcalls = msg.server_tool_calls || [];
    usage.search_calls += tcalls.filter((x) => x && x.type === "web_search" || (x && x.type === "search")).length;
    // 来源引用：message.annotations 的 url_citation
    const sources = [];
    (msg.annotations || []).forEach((a) => {
      const c = (a && (a.url_citation || a)) || {};
      if (c.url && !sources.some((s) => s.url === c.url)) sources.push({ url: c.url, title: c.title || "" });
    });
    tcalls.forEach((x) => {
      ((x && x.calls) || []).forEach((c2) => {
        (((c2 && c2.sources) || [])).forEach((s2) => {
          const u = s2 && (s2.url || (s2.page && s2.page.url));
          if (u && !sources.some((s) => s.url === u)) sources.push({ url: u, title: (s2.page && s2.page.title) || s2.title || "" });
        });
      });
    });
    if (!content) {
      return json({ ok: false, error: "智能体未返回正文（finish_reason=" + (ch.finish_reason || "未知") + "）" });
    }
    await env.ABANDONED.put(rlKey, String(used + 1), { expirationTtl: 3600 });
    await logUsage(env, identity, "advisor", usage, costOf(usage));
    return json({ ok: true, report: content, sources: sources.slice(0, 30),
      tool_calls: tcalls.length, finish_reason: ch.finish_reason || "",
      cost: costOnly(identity, usage), usage: usageOnly(identity, usage), at: new Date().toISOString() });
  }

  // 顾问式选型 第一步：把需求拆成采购条目（前端逐条目调用第二步，避免单请求超时）
  if (action === "plan_items") {
    const requirement = String(body.requirement || "").trim();
    const atts = { file_ids: (body.file_ids || []).slice(0, UPLOAD_MAX_N), images: (body.images || []).slice(0, UPLOAD_MAX_N) };
    if (requirement.length < 10 && !atts.file_ids.length && !atts.images.length)
      return json({ ok: false, error: "请粘贴采购需求，或上传需求文档/截图" });
    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法核验" });
    const usage = newUsage();
    try {
      const p = await dsPlanItems(key, requirement, atts);
      addUsage(usage, p.usage);
      await logUsage(env, identity, "plan", usage, costOf(usage));
      return json({ ok: true, items: p.items, source_hint: p.source_hint, cost: costOnly(identity, usage) });
    } catch (e) { return json({ ok: false, error: e && e.message ? e.message : "拆解需求失败" }); }
  }

  // 顾问式选型 第二步：对单个条目搜厂商官网 → 抓原文 → 给优先级排序推荐
  if (action === "verify_item") {
    const item = body.item || {};
    if (!item.name) return json({ ok: false, error: "缺少条目信息" });
    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法核验" });
    const rlKey = "crm:ai_irl:" + identity;
    const used = Number(await env.ABANDONED.get(rlKey)) || 0;
    if (used >= 40) return json({ ok: false, error: "本小时条目核验次数已达上限（40 次），请稍后再试" });
    const usage = newUsage();
    const qs = (item.queries || []).slice(0, 2);
    if (!qs.length) return json({ ok: false, error: "该条目缺少检索词" });
    const searches = await Promise.all(qs.map((q) => dsSearch(key, String(q), 10, true)));
    usage.search_calls += searches.filter((s) => s.ok).length;
    const all = [];
    searches.forEach((s) => s.results.forEach((x) => all.push(x)));
    const cands = pickWebCandidates(all, item.name, item.specs || []);
    if (!cands.length) {
      await env.ABANDONED.put(rlKey, String(used + 1), { expirationTtl: 3600 });
      return json({ ok: true, item: item.name, candidates: [], conclusion: "未找到可用的厂商规格页，建议补充该条目的品类与关键规格",
        clarify: [], searches: searches.map((s) => ({ ok: s.ok, error: s.error, count: s.results.length })), cost: costOnly(identity, usage) });
    }
    const specs = await Promise.all(cands.map(async (c, i) => {
      let text = (c.content && c.content.length >= 80) ? c.content.slice(0, SPEC_CAP) : "";
      if (!text) { const got = await dsFetch(key, c.url); if (got.ok) { text = got.text; usage.fetch_calls += 1; } }
      return { id: "c" + i, brand: c.domain, model: (c.title || c.domain).slice(0, 60), url: c.url,
        source_type: c.kind, ok: !!text, text, error: "" };
    }));
    try {
      const rk = await dsRankItem(key, item, specs);
      addUsage(usage, rk.usage);
      await env.ABANDONED.put(rlKey, String(used + 1), { expirationTtl: 3600 });
      await logUsage(env, identity, "item", usage, costOf(usage));
      // 命中的厂商页仍自动入登记表，下次走登记表模式免搜索/抓取费（沿用既有约定）
      const regAdded = await saveDiscovered(env, specs, identity);
      return json({ ok: true, item: item.name, candidates: rk.candidates, conclusion: rk.conclusion,
        clarify: rk.clarify, searched: cands.length, pages_used: specs.filter((s) => s.ok).length,
        registry_added: regAdded, cost: costOnly(identity, usage) });
    } catch (e) { return json({ ok: false, error: e && e.message ? e.message : "条目核验失败" }); }
  }

  // 管理员用量看板：按天聚合 + 最近明细（仅主管理员）
  if (action === "usage_stats") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const days = Math.min(31, Math.max(1, Number(body.days || 14)));
    const out = [];
    let sum = { calls: 0, token_in: 0, token_out: 0, cached: 0, search_calls: 0, fetch_calls: 0, cost_yuan: 0 };
    for (let i = 0; i < days; i++) {
      const d = new Date(Date.now() + 8 * 3600 * 1000 - i * 86400000);
      const day = d.toISOString().slice(0, 10);
      const a = (await env.ABANDONED.get("crm:ai_usage:" + day, "json")) || null;
      if (a) {
        out.push(a);
        sum.calls += a.calls; sum.token_in += a.token_in; sum.token_out += a.token_out;
        sum.cached += a.cached; sum.search_calls += a.search_calls; sum.fetch_calls += a.fetch_calls;
        sum.cost_yuan = Number((sum.cost_yuan + a.cost_yuan).toFixed(6));
      }
    }
    const log = (await env.ABANDONED.get("crm:ai_usage_log", "json")) || [];
    return json({ ok: true, days: out.reverse(), total: sum, recent: log.slice(0, 50),
      today: bjDate(), price_note: "单价取自官方价格页；PDF/Word 解析费（¥1.5/1000页）未计入，需另计" });
  }

  // 管理员删除误收的登记条目（内置条目不可删，只能删全网发现的）
  if (action === "reg_delete") {
    if (identity !== "admin") return json({ ok: false, error: "forbidden" }, 403);
    const url = String(body.url || "").trim();
    if (!url) return json({ ok: false, error: "缺少 url" }, 400);
    const saved = (await env.ABANDONED.get(REG_KV, "json")) || [];
    const left = saved.filter((m) => m && m.url !== url);
    if (left.length === saved.length) return json({ ok: false, error: "该条目不在可删登记表内（内置条目不可删）" }, 400);
    await env.ABANDONED.put(REG_KV, JSON.stringify(left));
    return json({ ok: true, url, left: left.length });
  }

  // 全网核验：任意品牌任意型号，现场搜索 → 筛厂商页 → 抓原文 → 大模型逐条比对
  if (action === "web_compare") {
    const requirement = String(body.requirement || "").trim();
    const atts = { file_ids: (body.file_ids || []).slice(0, UPLOAD_MAX_N), images: (body.images || []).slice(0, UPLOAD_MAX_N) };
    const usage = newUsage();
    if (requirement.length < 10 && !atts.file_ids.length && !atts.images.length)
      return json({ ok: false, error: "请粘贴采购需求，或上传需求文档/截图" });
    const key = await getKey(env);
    if (!key) return json({ ok: false, error: "管理员尚未配置 DeepSeek 密钥，无法核验" });
    const rlKey = "crm:ai_wrl:" + identity;
    const used = Number(await env.ABANDONED.get(rlKey)) || 0;
    if (used >= WEB_RL_LIMIT) return json({ ok: false, error: "本小时全网核验次数已达上限（" + WEB_RL_LIMIT + " 次），请稍后再试" });
    // 品牌/型号线索：用户给则按线索搜；不给则用需求文本前段作搜索词
    const hints = String(body.hints || "").split(/[,，;；\n]+/).map((s) => s.trim()).filter(Boolean).slice(0, MAX_QUERIES);
    let queries = [];
    let queryOrigin = "requirement-text";
    // ex 必须在 if/else 之外声明：候选筛选与返回值都要用它，
    // 之前用 const 声明在 else 块内导致块外引用 ReferenceError → Worker 崩 → HTTP 500（2026-12-29 实测）
    let ex = { ok: false, queries: [], category: "", key_terms: [], usage: null, error: "" };
    if (hints.length) {
      queries = hints.map((h) => h + " 规格参数");
      queryOrigin = "user-hints";
    } else {
      // 不再要求用户另填线索：直接从需求文本/附件里提取检索词
      ex = await dsExtractQueries(key, requirement, atts); addUsage(usage, ex.usage);
      if (ex.ok) { queries = ex.queries; queryOrigin = "extracted-from-requirement"; }
      else {
        const fallback = requirement.trim() ? requirement.slice(0, 60) : "";
        const fallbackQuery = (fallback ? fallback + " 规格参数" : "");
        if (!fallbackQuery) return json({ ok: false, error: "无法从需求或附件中提取检索词：" + ex.error +
          "。请补充一句设备品类与关键规格（如：信创台式机 国产x86 16G 512G 麒麟）" });
        queries = [fallbackQuery];
        queryOrigin = "fallback-text";
      }
    }
    const searches = await Promise.all(queries.map((q) => dsSearch(key, q, 10, true)));
    usage.search_calls += searches.filter((s) => s.ok).length;
    const all = [];
    searches.forEach((s) => s.results.forEach((r) => all.push(r)));
    let cands = pickWebCandidates(all, ex.category, ex.key_terms);
    let searchVia = "deepseek-search";
    // 官方 Search 全部失败时降级到 Bing 网页搜索（结果质量较低，会如实标注）
    if (!cands.length && searches.every((s) => !s.ok)) {
      const bs = await Promise.all(queries.map((q) => bingSearch(q)));
      const bAll = [];
      bs.forEach((s) => s.results.forEach((r) => bAll.push(r)));
      cands = pickWebCandidates(bAll, ex.category, ex.key_terms);
      searchVia = "bing-fallback";
    }
    if (!cands.length) return json({ ok: false, error: "未找到可用的厂商规格页，请补充品牌/型号线索",
      search_via: searchVia,
      searches: searches.map((s) => ({ ok: s.ok, error: s.error, count: s.results.length })) });
    // 搜索已带正文则直接用（省一次 Fetch 计费）；没有正文再调 Fetch 取 Markdown
    const specs = await Promise.all(cands.map(async (c, i) => {
      let text = (c.content && c.content.length >= 80) ? c.content.slice(0, SPEC_CAP) : "";
      let err = "";
      if (!text) {
        const got = await dsFetch(key, c.url); if (got.ok) usage.fetch_calls += 1;
        if (got.ok) text = got.text; else err = got.error;
      }
      const label = (c.title || c.domain || "").slice(0, 60);
      return { id: "web"+ i, brand: c.domain, model: label, url: c.url,
        source_type: c.kind, ok: !!text, text, error: err,
        authority: c.authority, score: c.score };
    }));
    let result;
    try { const cmp = await deepseekCompare(key, requirement, specs, atts); result = cmp.parsed; addUsage(usage, cmp.usage); }
    catch (e) { return json({ ok: false, error: e && e.message ? e.message : "核验失败" }); }
    await env.ABANDONED.put(rlKey, String(used + 1), { expirationTtl: RL_TTL });
    // 命中并已抓到正文的厂商页自动入登记表，下次走登记表模式即不再产生搜索/抓取费
    const regAdded = await saveDiscovered(env, specs, identity);
    await logUsage(env, identity, "web", usage, costOf(usage));
    return json({ ok: true, mode: "web", queries, query_origin: queryOrigin, search_via: searchVia, registry_added: regAdded,
      searches: searches.map((s) => ({ ok: s.ok, error: s.error, count: s.results.length })),
      candidates: cands.map((c) => ({ url: c.url, domain: c.domain, title: c.title, kind: c.kind })),
      clauses: result.clauses || [], usage: usageOnly(identity, usage), cost: costOnly(identity, usage),
      models: (result.models || []).map((m) => {
        const sp = specs.find((x) => x.id === m.id) || {};
        const vs = m.verdicts || [];
        const known = vs.filter((v) => v.verdict === "pass" || v.verdict === "fail").length;
        return { id: m.id, brand: sp.brand || "", model: sp.model || "", url: sp.url || "",
          source_type: sp.source_type || "", fetched: !!sp.ok, fetch_error: sp.error || "",
          text_chars: (sp.text || "").length, coverage: vs.length ? Math.round(known / vs.length * 100) : 0,
          low_evidence: vs.length > 0 && known / vs.length < 0.4,
          verdicts: vs };
      }),
      category: ex.category || "", key_terms: ex.key_terms || [],
      note: result.note || "", fetched_at: new Date().toISOString() });
  }

  return json({ ok: false, error: "unknown action" }, 400);
}