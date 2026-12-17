# -*- coding: utf-8 -*-
"""合肥欣奕华 SRM 供应商门户（寻源大厅）公告采集。

与中化不同，这个平台必须登录态：列表与详情匿名访问都是 401。但实测两点让它仍然
可以无人值守跑：
  1. 只要 `Authorization: Bearer <jwt>`，不需要 Cookie；
  2. 请求要带 `Content-Sign`，算法是从站点线上前端包里取出的固定盐三重 MD5，
     Python 可离线复算（sineva_probe.py 已实测 200 / 91 条）。

token 有效期 30 天且无 refresh 机制，来源优先级：
  环境变量 SINEVA_TOKEN > 仓库外本地文件 ../_transfer/sineva_token.txt
两者都没有就跳过（不报错中断整条 CI），并在日志里写清原因——绝不把 token 写进仓库。

技术要求正文在接口的 sourcingMaterials[].specs / .description 里（自由文本），
所以本平台条目可交给选型助手的"粘贴需求文本"解析；但站点不提供预算
（sourcingRoundBidMinAmount/MaxAmount 实测为 null），也没有答疑澄清截止字段，
这两个字段一律留空，不编造。

刻意不入库：采购执行人姓名（sourcingExecutorName，属个人信息）、我方报价金额与
报价附件（priceSheetDetailList/priceSheetFileList，属我方商业秘密）。
"""
import calendar
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.request

BASE = "https://srm.imsineva.cn:7774"
PAGE_PATH = "/jbl/api/sup/source/sourcing_hall/page"
DETAIL_PATH = "/jbl/api/sup/source/sourcing_hall/offer_detail/"
SALT = "OoZi3kZ3B0MF91Kx"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "data", "sy_items.json")
TOKEN_FILE = os.path.join(HERE, "..", "_transfer", "sineva_token.txt")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
DETAIL_LIMIT = 300  # 站点大厅总量小（实测 91），全量补详情成本可接受

CATS = [(u"服务器", re.compile(u"服务器|塔式|机架|2288|ST58|ThinkSystem")),
        (u"笔记本", re.compile(u"笔记本|便携式")),
        (u"终端整机", re.compile(u"台式机|台式计算机|一体机|工作站|计算机|显示器")),
        (u"网络", re.compile(u"交换机|路由器|防火墙|上网行为|无线|网关|数采网关")),
        (u"存储", re.compile(u"存储|磁盘|NAS")),
        (u"基础软件", re.compile(u"操作系统|数据库|中间件|软件")),
        (u"IT配件", re.compile(u"内存|硬盘|固态|电源|配件|键鼠|打印"))]


def md5hex(s):
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def sign_of(body):
    """站点签名：md5(md5(md5(body) + 盐))。body 必须与发送的字节串逐字一致。"""
    return md5hex(md5hex(md5hex(body) + SALT))


def read_token():
    tok = (os.environ.get("SINEVA_TOKEN") or "").strip()
    if tok:
        return tok, "env"
    if os.path.isfile(TOKEN_FILE):
        t = open(TOKEN_FILE, encoding="utf-8").read().strip()
        if t:
            return t, "file"
    return "", "none"


def call(path, body, token):
    req = urllib.request.Request(BASE + path, data=body.encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json",
                                          "Authorization": "Bearer " + token,
                                          "Content-Sign": sign_of(body),
                                          "User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode("utf-8", "replace") or "{}")


def call_get(path, token):
    req = urllib.request.Request(BASE + path, headers={"Authorization": "Bearer " + token,
                                                      "User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode("utf-8", "replace") or "{}")


def utc_epoch(iso):
    """站点时间戳是 UTC ISO（2026-05-26T03:01:00.000Z）。用 timegm 解析成 epoch，
    不依赖本机时区，避免在不同机器上跑出差 8 小时的日期。"""
    s = (iso or "").strip()
    if not s:
        return None
    try:
        t = time.strptime(s[:19], "%Y-%m-%dT%H:%M:%S")
    except ValueError:
        return None
    return calendar.timegm(t)


def bj(iso):
    e = utc_epoch(iso)
    if e is None:
        return (iso or "")[:16].replace("T", " ")
    return time.strftime("%Y-%m-%d %H:%M", time.gmtime(e + 8 * 3600))


def to_ms(iso):
    e = utc_epoch(iso)
    return None if e is None else e * 1000


def category(texts):
    s = " ".join(x for x in texts if x)
    for name, pat in CATS:
        if pat.search(s):
            return name
    return u"其他"


def created_from_detail(dd):
    """站点没有独立 publishTime；创建时间藏在轮次里，按可能的路径依次找。"""
    for key in ("createdDate", "createTime"):
        if dd.get(key):
            return dd[key]
    for r in (dd.get("sourcingRoundList") or []):
        if isinstance(r, dict):
            src = r.get("sourcing") or {}
            if isinstance(src, dict) and src.get("createdDate"):
                return src["createdDate"]
            if r.get("createdDate"):
                return r["createdDate"]
    return ""


def load_old():
    if not os.path.isfile(OUT):
        return {}
    try:
        raw = open(OUT, encoding="utf-8").read()
        old = json.loads(raw or "{}")
    except Exception:
        return {}
    return dict((str(x.get("id")), x) for x in (old.get("items") or []) if x.get("id"))


def main():
    token, src = read_token()
    if not token:
        print(u"[sy] 跳过：没有 token（设 SINEVA_TOKEN 或放 ../_transfer/sineva_token.txt）。"
              u"欣奕华接口必须登录态，无 token 无法采集，沿用库内数据。")
        return
    print(u"[sy] token 来源 %s，长度 %d" % (src, len(token)))

    body = ('{"fromClientType":"pc","number":%d,"size":200,"direction":"DESC",'
            '"property":"createdDate","sorts":[],"rules":[],"debugFlag":false}')
    rows, num, total = [], 0, None
    while total is None or num * 200 < total:
        d = call(PAGE_PATH, body % num, token)
        page = d.get("content") or []
        rows.extend(page)
        total = d.get("totalElements") or 0
        if not page or len(page) < 200:
            break
        num += 1
        if num > 20:
            break
    print(u"[sy] 大厅 %s 条，本次取回 %d 条" % (total, len(rows)))

    items = []
    priv = {}
    for r in rows:
        sid = str(r.get("sourcingId") or "")
        if not sid:
            continue
        it = {
            "id": sid, "platform": "sy",
            "title": r.get("sourcingName") or "",
            "sourcing_no": r.get("sourcingNo") or "",
            "mode": r.get("sourcingModeName") or "",
            "join_type": r.get("sourcingJoinTypeEk") or "",
            "purorg": r.get("sourcingPurorgName") or "",
            "cur_round": r.get("sourcingCurRoundSeq"),
            "source_url": BASE + "/#/sourcing-hall/offer/" + sid,
        }
        items.append(it)
        # 我方参与结果（已报价/胜出中标/放弃/待报价）只写仓库外的本机文件：
        # data/ 会被 CI 提交到公开仓库，这类信息一旦入库就等于公开
        priv[sid] = {"no": r.get("sourcingNo") or "",
                     "status": r.get("sourcingRoundSupplierStageStatusDesc") or "",
                     "status_ek": r.get("sourcingRoundSupplierStageStatusEk") or ""}
    if priv:
        try:
            pdir = os.path.dirname(TOKEN_FILE)
            if not os.path.isdir(pdir):
                os.makedirs(pdir)
            open(TOKEN_FILE.replace("sineva_token.txt", "sy_private.json"), "w",
                 encoding="utf-8").write(json.dumps(priv, ensure_ascii=False, indent=1))
            print(u"[sy] 我方参与结果 %d 条 → 仓库外本机文件（不入库）" % len(priv))
        except Exception as e:
            print(u"[sy] 我方结果落盘失败（不影响公告采集）: %s" % str(e)[:60])

    todo = items[:DETAIL_LIMIT]
    print(u"[sy] 补详情 %d 条" % len(todo))
    bad = 0
    for it in todo:
        try:
            dd = call_get(DETAIL_PATH + it["id"], token)
        except (urllib.error.URLError, urllib.error.HTTPError, ValueError) as e:
            bad += 1
            it["detail_ready"] = False
            print(u"[sy]   详情失败 %s: %s" % (it["id"], str(e)[:60]))
            time.sleep(1.0)
            continue
        mats = dd.get("sourcingMaterials") or []
        it["detail_ready"] = True
        it["company"] = next((m.get("companyName") for m in mats if m.get("companyName")), "")
        it["purorg"] = it["purorg"] or (dd.get("purorgName") or "")
        it["stage"] = dd.get("sourcingStageEk") or ""
        it["stage_status"] = dd.get("sourcingStageStatusEk") or ""
        end_iso = dd.get("sourcingRoundValidEndTime") or ""
        it["end_time"] = bj(end_iso)
        it["end_ms"] = to_ms(end_iso)
        cre = created_from_detail(dd)
        it["publish_date"] = bj(cre)
        it["pub_date"] = it["publish_date"][:10]
        rows_m = []
        for m in mats:
            rows_m.append({
                "name": m.get("matName") or m.get("name") or "",
                "qty": m.get("qty"),
                "unit": m.get("unitName") or m.get("measurementUnitName") or "",
                "brand": m.get("brand") or "",
                "model": m.get("model") or "",
                "cat": m.get("matCategoryName") or "",
                "specs": (m.get("specs") or "").strip(),
                "description": (m.get("description") or "").strip(),
            })
        it["materials"] = rows_m
        it["specs_len"] = sum(len(x["specs"]) + len(x["description"]) for x in rows_m)
        it["category"] = category([x["name"] for x in rows_m] + [x["specs"] for x in rows_m]
                                  + [it["title"]])
        it["budget"] = None  # 站点该字段实测为 null，不编造
        time.sleep(0.4)
    if bad:
        print(u"[sy] 详情失败 %d 条，已标记 detail_ready=false" % bad)

    now_ms = int(time.time() * 1000)
    for it in items:
        ms = it.get("end_ms")
        it["is_end"] = 1 if (ms is None or ms < now_ms) else 0

    old = load_old()
    merged = dict(old)
    merged.update(dict((x["id"], x) for x in items))
    keep = list(merged.values())
    # 老快照里可能还留着隐私字段，这个文件会被 CI 提交到公开仓库，一律剔除
    stripped = 0
    for x in keep:
        for k in ("my_status", "my_status_ek", "supplier_name", "supplier_code"):
            if k in x:
                x.pop(k, None)
                stripped += 1
    keep.sort(key=lambda x: x.get("publish_date") or "", reverse=True)
    doc = {"updated_at": time.strftime("%Y-%m-%d %H:%M", time.localtime()),
           "platform": "sy", "platform_name": u"欣奕华采购", "token_source": src,
           "hall_total": total, "total": len(keep), "items": keep}
    if not os.path.isdir(os.path.dirname(OUT)):
        os.makedirs(os.path.dirname(OUT))
    open(OUT, "w", encoding="utf-8").write(json.dumps(doc, ensure_ascii=False, indent=1))
    live = len([x for x in keep if x.get("is_end") == 0])
    import collections
    st = collections.Counter((priv.get(x["id"]) or {}).get("status") or u"未标注" for x in keep)
    print(u"[sy] 入库 %d 条（报价未截止 %d，剔除隐私字段 %d 处）→ %s"
          % (len(keep), live, stripped, OUT))
    print(u"[sy] 我方状态（仅本机统计，不入库不上站） " +
          u" / ".join(u"%s %d" % (k, v) for k, v in st.most_common()))


if __name__ == "__main__":
    main()
