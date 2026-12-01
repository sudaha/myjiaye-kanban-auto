// 内部协作 CRM API（Cloudflare Pages Functions + KV，复用 ABANDONED namespace）
// 二级密码 API 级防护：
//   - 口令只存 SHA-256 哈希，前端不持有密码；
//   - auth 成功后签发随机 token（KV session，7 天 TTL），后续所有数据接口必须带
//     x-crm-token，无 token / token 失效一律 403，连数据存在性都不泄露；
//   - 连续 5 次密码错误锁定 15 分钟。
// KV 键：
//   crm:records        -> {id: record} 全部客户/项目档案
//   crm:tok:<token>    -> "1"（TTL 7 天）
//   crm:fail           -> 连续失败次数（TTL 10 分钟）
//   crm:lock           -> "1"（TTL 15 分钟，锁定标记）
//   crm:file:<uuid>    -> base64 附件内容
const PASSWORD_SHA = "5bb266ad8bf26fde46039477f4009729dc624661c1a31805e1281f91d710fa0c";
const TOKEN_TTL = 60 * 60 * 24 * 7;
const MAX_FAIL = 5;
const LOCK_TTL = 15 * 60;
const MAX_B64 = 34000000; // ≈25MB 二进制

const STAGES = ["线索", "跟进中", "已投标", "中标", "丢单"];
const SOURCES = ["央采", "国铁", "保利", "其他"];

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function sha256hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function validToken(env, t) {
  if (!t || typeof t !== "string" || t.length !== 36) return false;
  return (await env.ABANDONED.get("crm:tok:" + t)) === "1";
}

function cleanRecord(r) {
  if (!r || typeof r !== "object" || !r.id) return null;
  const rec = {
    id: String(r.id).slice(0, 64),
    name: String(r.name || "").slice(0, 120),
    source: SOURCES.indexOf(r.source) >= 0 ? r.source : "其他",
    contact: String(r.contact || "").slice(0, 120),
    budget: String(r.budget || "").slice(0, 40),
    stage: STAGES.indexOf(r.stage) >= 0 ? r.stage : "线索",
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

export async function onRequestPost(context) {
  const env = context.env;
  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return json({ ok: false, error: "bad json" }, 400);
  }
  const action = body.action;

  // ---- auth：二级密码换 token ----
  if (action === "auth") {
    if (await env.ABANDONED.get("crm:lock")) {
      return json({ ok: false, error: "locked" }, 403);
    }
    const pw = String(body.password || "");
    if (pw && (await sha256hex(pw)) === PASSWORD_SHA) {
      await env.ABANDONED.delete("crm:fail");
      const token = crypto.randomUUID();
      await env.ABANDONED.put("crm:tok:" + token, "1", { expirationTtl: TOKEN_TTL });
      return json({ ok: true, token });
    }
    const fails = (Number(await env.ABANDONED.get("crm:fail")) || 0) + 1;
    if (fails >= MAX_FAIL) {
      await env.ABANDONED.put("crm:lock", "1", { expirationTtl: LOCK_TTL });
      await env.ABANDONED.delete("crm:fail");
      return json({ ok: false, error: "locked" }, 403);
    }
    await env.ABANDONED.put("crm:fail", String(fails), { expirationTtl: 10 * 60 });
    return json({ ok: false, error: "bad password" }, 403);
  }

  // ---- 以下接口全部需要有效 token ----
  const token = context.request.headers.get("x-crm-token");
  if (!(await validToken(env, token))) {
    return json({ ok: false, error: "forbidden" }, 403);
  }

  if (action === "list") {
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    const records = Object.values(map).sort((a, b) =>
      String(b.updated || "").localeCompare(String(a.updated || "")));
    return json({ ok: true, records });
  }

  if (action === "save") {
    const rec = cleanRecord(body.record);
    if (!rec) return json({ ok: false, error: "bad record" }, 400);
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    map[rec.id] = rec;
    await env.ABANDONED.put("crm:records", JSON.stringify(map));
    return json({ ok: true, id: rec.id });
  }

  if (action === "del") {
    const id = String(body.id || "").slice(0, 64);
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    if (!map[id]) return json({ ok: false, error: "not found" }, 404);
    delete map[id];
    await env.ABANDONED.put("crm:records", JSON.stringify(map));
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
    rec.files = rec.files || [];
    rec.files.push({ id: fid, name, size: Math.round(b64.length * 0.75), at: new Date().toISOString().slice(0, 16).replace("T", " ") });
    map[rid] = rec;
    await env.ABANDONED.put("crm:records", JSON.stringify(map));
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
    await env.ABANDONED.delete("crm:file:" + fid);
    const map = (await env.ABANDONED.get("crm:records", "json")) || {};
    const rec = map[rid];
    if (rec && rec.files) {
      rec.files = rec.files.filter((f) => f.id !== fid);
      map[rid] = rec;
      await env.ABANDONED.put("crm:records", JSON.stringify(map));
    }
    return json({ ok: true });
  }

  return json({ ok: false, error: "unknown action" }, 400);
}
