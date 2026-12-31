# -*- coding: utf-8 -*-
"""中国中煤供应链平台「非招采购」公告采集。

契约来源：_diag/zhongmei_recon_1228.md（2026-12-28 只读侦察，逐字段实测）。
接口都在 /noauth/ 下，实测匿名可取列表与详情，不需要 token / Cookie / UKey。

与央采口径对齐的三处妥协（均为实测事实，不是推断）：
  1. 中煤没有类目字段，只有 itemTypeStr(货物/服务/工程) 与 buyTypeStr(采购方式)，
     所以类目在本地按央采同一套关键词归类，输入 = 标题 + 详情 items[].materialName。
  2. endTime 在 500 条样本里全为 null，真实截止只写在正文「报价截止时间：…」，
     因此截止时间靠正文正则解析；解析不到就留空，绝不编造。
  3. 列表与详情都没有任何金额字段，预算一律留空，不显示假数字。

标题过滤参数 articleName / keyword 匿名实测返回 0 条，服务端关键词过滤不可用，
只能按 timeStart/timeEnd 时间窗拉列表后本地判类。
"""
import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

BASE = "https://ego.chinacoal.com"
LIST_URL = BASE + "/dyc/busicommon/noauth/qryArticleList"
DETAIL_URL = BASE + "/dyc/busicommon/noauth/qryArticleInfo"
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
OUT = os.path.join(DATA, "zhongmei_items.json")
CACHE = os.path.join(DATA, "zhongmei_details.json")

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36")
HEADERS = {
    "Content-Type": "application/json;charset=UTF-8",
    "Accept": "application/json, text/plain, */*",
    "User-Agent": UA,
    "Origin": BASE,
    "Referer": BASE + "/",
}
# 该站曾弹出「访问过于频繁」，节流保守：每次请求间隔 >= 3 秒，限流退避 25 秒
GAP = 5.0          # 实测 3 秒间隔仍触发「访问过于频繁」，详情接口更敏感，提到 5 秒
BACKOFF = 25.0
IT_CATS = ("服务器", "存储", "视频会议", "打印机", "网络安全", "网络", "计算机")

# 两个板块的子栏目名称与 objType 映射均经页面原文 + 接口标题双向核对（2026-12-28）：
#   招标侧左侧菜单「招标信息」，非招侧「非招信息」，两侧名称不同，不可互相套用。
#   objType 数值由标题自证：招标 objType=1 返回 21167 条与页面「招标公告」条数一致。
SECTIONS = {
    "zhaobiao": {
        "name": "招标采购",
        "source": 2,
        "cols": {1: "招标公告", 2: "变更公告", 3: "中标公告", 4: "候选人公示", 5: "终止公告"},
    },
    "feizhao": {
        "name": "非招采购",
        "source": 1,
        "cols": {1: "采购公告", 2: "变更公告", 3: "中选公告", 4: "采购公示"},
    },
}
# 结果类子栏目（中标/中选/候选人公示/终止）不是可参与商机，前端据此区分
RESULT_COLS = ("中标公告", "中选公告", "候选人公示", "终止公告")


def log(msg):
    print("[zhongmei] %s" % msg, flush=True)


def post(url, payload, tries=3):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    last = None
    for i in range(tries):
        req = urllib.request.Request(url, data=body, headers=HEADERS, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                raw = r.read().decode("utf-8", "replace")
            obj = json.loads(raw)
            code = str(obj.get("code"))
            msg = str(obj.get("message") or "")
            if code == "0":
                return obj.get("data")
            last = "code=%s message=%s" % (code, msg)
            if "频繁" in msg or "限流" in msg or code == "429":
                log("  限流，退避 %.0fs：%s" % (BACKOFF, last))
                time.sleep(BACKOFF)
                continue
            # 业务失败（如 id 不存在返回 code=1 系统异常）不重试，直接返回 None
            log("  业务失败：%s" % last)
            return None
        except urllib.error.HTTPError as e:
            last = "HTTP %s" % e.code
            if e.code in (429, 503):
                log("  %s，退避 %.0fs" % (last, BACKOFF))
                time.sleep(BACKOFF)
                continue
            log("  %s，不重试" % last)
            return None
        except Exception as e:
            last = "%s: %s" % (type(e).__name__, e)
            time.sleep(5)
    log("  重试耗尽：%s" % last)
    return None


def strip_tags(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return html.unescape(re.sub(r"\s+", " ", s)).strip()


def parse_deadline(content_html):
    """正文里的报价/报名截止时间。endTime 字段实测全 null，只能走正文。"""
    t = strip_tags(content_html)
    pats = [
        r"报价截止时间[：:]\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)",
        r"报价截止[：:]\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)",
        r"报名截止时间[：:]\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)",
        r"递交.*?截止时间[：:]\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)",
        r"截止(?:时间|日期)[：:]\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)",
        r"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s*（北京时间）",
        r"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s*\(北京时间\)",
        r"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s*前(?:截止|递交|提交|报名|报价)",
    ]
    for p in pats:
        m = re.search(p, t)
        if m:
            v = m.group(1).replace("T", " ").strip()
            return v + ":00" if len(v) == 16 else v
    return None


def _material_core(s):
    """只取物资名首段作判类输入。
    中煤 materialName 形如「名称|品牌|型号|规格|单位」，后面几段常是尺寸/容量/纸张规格，
    拿整串去匹配会把「1000mL」「A4」这类规格当成品牌，也会让化验用品混进计算机类。"""
    return (s or "").split("|")[0].strip()


# 中煤是杂货清单：一条公告几十上百项，命中一两项 IT 词不代表整条是 IT 采购。
# 这些词出现在物资名里一律不作为 IT 判据（实测误判来源）。
NOT_IT = ("化验", "试剂", "玻璃器皿", "烧杯", "量筒", "容量瓶", "滴定", "移液", "滤纸", "滤膜",
          "广告材料", "铜版纸", "相纸", "打印纸", "复印纸", "标签纸", "色带", "硒鼓", "墨盒",
          "碳粉", "耗材", "办公用纸", "纸张", "文具", "劳保", "服装", "被服", "五金",
          "电缆", "电线", "轴承", "液压", "阀门", "管件", "法兰", "螺栓", "螺母",
          "模块", "断路器", "接触器", "继电器", "熔断器", "变频器", "PLC", "电铲",
          "测试仪", "窥视仪", "互感器", "摄像机", "监控类材料", "日用百货", "工会物品",
          "洗扫", "继保", "开关配件", "身心健康", "运维", "光伏发电")


def categorize(title, items):
    """与央采同一套八类关键词，但输入收紧：标题 + 各项物资名首段（不含规格段）。"""
    text = (title or "") + " " + " ".join(_material_core(it.get("materialName")) for it in (items or []))
    if any(k in text for k in NOT_IT):
        return "其他"
    # 「C86计算节点设备」这类不含「服务器」字样，此前被归为其他而漏掉，实测漏过真实商机
    if "服务器" in text or "计算节点" in text or "节点设备" in text:
        return "服务器"
    if any(k in text for k in ("统一存储", "磁盘阵列", "网络存储", "对象存储", "NAS", "SAN存储")):
        return "存储"
    if any(k in text for k in ("视频会议", "音频系统")):
        return "视频会议"
    # 央采平台只有打印设备，中煤混着耗材：「标签打印纸」会命中「打印」，必须排除
    if any(k in text for k in ("打印", "复印", "多功能一体机")):
        if not any(k in text for k in ("打印纸", "复印纸", "标签纸", "色带", "硒鼓", "墨盒", "碳粉", "耗材")):
            return "打印机"
    if any(k in text for k in ("防火墙", "WAF", "零信任", "堡垒机", "加密认证网关", "加密网关",
                               "安全网关", "入侵检测", "入侵防御", "态势感知", "纵向加密")):
        return "网络安全"
    if any(k in text for k in ("交换机", "路由器", "无线AP", "负载均衡", "光模块", "网络存储设备")):
        return "网络"
    # 裸词「一体机」「计算机」「网关」「存储」在中煤会命中洗扫机/测试仪/继保开关/光伏，
    # 一律不作判据，只认明确设备词。
    if any(k in text for k in ("台式计算机", "台式电脑", "台式机", "笔记本电脑", "便携式计算机",
                               "多功能一体机", "图形工作站", "云桌面",
                               "瘦客户机", "信创终端", "信创整机", "工业计算机", "工控机")):
        return "计算机"
    return "其他"


def _looks_partno(s):
    """工业备件号（西门子 6ES7…/3NE… 等）不是品牌，实测会整屏污染品牌栏。"""
    if not s:
        return False
    letters = sum(c.isalpha() for c in s)
    digits = sum(c.isdigit() for c in s)
    return digits >= 4 and digits > letters * 2


# 已知品牌白名单（含用户重点品牌）。中煤 materialName 第二段常是型号而非品牌，
# 实测反例：MDR-20DC12V / USR-TCP232-304 / PSDC-C86NODE1-C05 / PSTunnel-2000G。
# 认不出就留空记「未披露」，绝不拿型号冒充品牌。
KNOWN_BRANDS = (
    "华为", "联想", "清华同方", "软通华方", "紫光", "新华三", "华三", "H3C", "深信服",
    "浪潮", "曙光", "中兴", "ZTE", "锐捷", "思科", "Cisco", "戴尔", "Dell", "惠普", "HPE",
    "HP", "长城", "同方", "飞腾", "兆芯", "海光", "龙芯", "麒麟", "统信", "UOS",
    "奇安信", "天融信", "启明星辰", "绿盟", "安恒", "山石", "网神", "信安世纪",
    "研华", "研祥", "大众计算机", "超越", "超越申威", "申威", "宝德", "中科可控",
)


def _brand_like(s):
    """中煤 materialName 段数不固定，第2段可能是品牌也可能是规格。
    实测反例：「标签打印纸|300mm*25m|型号PO100」第2段是尺寸不是品牌。"""
    if not s or len(s) > 20:
        return False
    if re.search(r"(mm|cm|×|\*|规格|尺寸|型号|英寸|寸)", s, re.I):
        return False
    if re.fullmatch(r"[\d\.\s\*×xX]+", s):
        return False
    if _looks_partno(s):
        return False
    # 含中文的短串视为品牌（如「深信服」「新华三」），但必须不带数字与括号备注：
    # 实测反例「PSTunnel-2000G(仅供参考）」含中文却是型号，不能当品牌。
    if (re.search(r"[一-龥]", s) and not re.search(r"\d", s)
            and not re.search(r"[()（）\[\]【】]", s)
            and not re.search(r"(有限公司|股份|集团|仅供参考|参考|或同等)", s)):
        return True
    # 纯拉丁串只认白名单，其余（多为型号）一律不作
    low = s.lower()
    return any(low == b.lower() or low.startswith(b.lower() + " ") for b in KNOWN_BRANDS)


def split_material(s):
    """名称|品牌|型号|规格|单位，段数不固定；判不出品牌就留空，绝不拿规格冒充。"""
    parts = [p.strip() for p in (s or "").split("|")]
    name = parts[0] if parts else ""
    brand = parts[1] if len(parts) >= 2 and _brand_like(parts[1]) else ""
    model = ""
    for p in parts[1:]:
        if p.startswith("型号"):
            model = p[2:].strip(" ：:")
            return name, brand, model, ""
    if brand and len(parts) >= 3:
        model = parts[2]
    spec = " ".join(p for p in parts[1:] if p != brand and p != model)
    return name, brand, model, spec


def norm_item(row, detail, section="feizhao", col_name="采购公告"):
    d = detail or {}
    items = d.get("items") or []
    prods = []
    for it in items:
        name, brand, model, spec = split_material(it.get("materialName"))
        prods.append({
            "material_code": it.get("materialCode") or "",
            "material_name": it.get("materialName") or "",
            "name": name,
            "brand": brand,
            "model": model,
            "spec": spec,
            "unit": it.get("unit") or "",
            "count": it.get("purchaseCount"),
            "delivery_date": (it.get("deliveryDate") or "")[:10] or None,
        })
    title = row.get("articleName") or d.get("articleName") or ""
    cat = categorize(title, items)
    # 2026-12-31 用户口径：宁可不匹配也要抓进来。杂货单里只要有一项 IT 物资就整条保留，
    # 不再因 IT 占比低而降级丢弃（此前 <30% 直接丢，会漏掉混在长清单里的真实商机）。
    if cat not in IT_CATS and items:
        hit = sum(1 for it in items
                  if categorize("", [it]) in IT_CATS)
        if hit > 0:
            cat = "待确认"
    content = d.get("articleContent") or ""
    return {
        "id": str(row.get("id") or d.get("id") or ""),
        "title": title,
        "business_code": row.get("businessCode") or "",
        "org_name": row.get("subBeOrgName") or "",
        "publish_date": (row.get("createTime") or "")[:10],
        "publish_time": row.get("createTime") or "",
        "end_time": parse_deadline(content) or (row.get("endTime") or None),
        "budget_amount": None,          # 实测无金额字段，留空不编造
        "category": cat,
        "buy_type": row.get("buyTypeStr") or "",
        "item_type": row.get("itemTypeStr") or "",
        "obj_type": row.get("objType"),
        "section": section,
        "section_name": SECTIONS[section]["name"],
        "column": col_name,
        "is_result": col_name in RESULT_COLS,
        "products": prods,
        "brands": ",".join(sorted({p["brand"] for p in prods if p["brand"]})),
        "attachments": [{"name": f.get("fileName") or "", "url": f.get("fileUrl") or ""}
                        for f in (d.get("files") or [])],
        "url": BASE + "/#/announcementInquiryDetail?id=" + str(row.get("id") or ""),
        "has_detail": bool(detail),
        "content_text": strip_tags(content)[:2000],
    }


def load_cache():
    if os.path.exists(CACHE):
        try:
            return json.load(open(CACHE, encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=14, help="回溯天数（按发布 createTime 窗口）")
    ap.add_argument("--sections", default="both",
                    help="板块：both=招标+非招（默认）/ zhaobiao=只招标 / feizhao=只非招")
    ap.add_argument("--cols", default="all",
                    help="子栏目：all=全部（默认）/ 逗号分隔的 objType，如 1,2（两侧通用编号）")
    objhelp = "只取前 N 条详情做样本验证"
    ap.add_argument("--limit-details", type=int, default=0, help=objhelp)
    ap.add_argument("--max-pages", type=int, default=40)
    ap.add_argument("--page-size", type=int, default=100)
    ap.add_argument("--no-detail", action="store_true", help="只拉列表，不取详情（类目只能靠标题）")
    ap.add_argument("--all-types", action="store_true", help="连工程/服务也取详情（默认只取货物）")
    ap.add_argument("--max-seconds", type=int, default=0,
                    help="总耗时预算（秒），到点停止取详情并保留已抓结果；0=不限。CI 必须设，防止拖垮部署")
    args = ap.parse_args()

    t0 = time.time()
    deadline = t0 + args.max_seconds if args.max_seconds > 0 else None
    end = dt.datetime.now()
    start = end - dt.timedelta(days=args.days)
    ts = start.strftime("%Y-%m-%d 00:00:00")
    te = end.strftime("%Y-%m-%d 23:59:59")
    secs = ["zhaobiao", "feizhao"] if args.sections == "both" else [args.sections]
    secs = [s for s in secs if s in SECTIONS]
    picked = None if args.cols == "all" else {int(x) for x in args.cols.split(",") if x.strip()}
    log("窗口 %s ~ %s，板块 %s，子栏目 %s" % (
        ts, te, "+".join(SECTIONS[s]["name"] for s in secs), args.cols))

    rows = []
    seen = set()
    for sec in secs:
        cfg = SECTIONS[sec]
        for ot, col_name in cfg["cols"].items():
            page = 1
            while page <= args.max_pages:
                body = {
                    "pageNo": page, "pageSize": args.page_size,
                    "keyword": "", "articleName": "", "businessCode": "",
                    "timeStart": ts, "timeEnd": te,
                    "bidPackageCode": "", "objTypes": "",
                    "objType": ot, "source": cfg["source"],
                }
                data = post(LIST_URL, body)
                if not data or not data.get("rows"):
                    break
                for r in data["rows"]:
                    rid = str(r.get("id"))
                    if rid not in seen:
                        seen.add(rid)
                        r["_section"] = sec
                        r["_column"] = col_name
                        rows.append(r)
                log("  [%s/%s] 第%d页 %d条（累计%d，总%s）" % (
                    cfg["name"], col_name, page, len(data["rows"]), len(rows),
                    data.get("recordsTotal")))
                if page >= int(data.get("total") or 1):
                    break
                page += 1
                time.sleep(GAP)

    if not rows:
        log("窗口内零条，检查时间窗或限流")
        save_json(OUT, {"source": "zhongmei", "fetched_at": end.strftime("%Y-%m-%d %H:%M:%S"),
                        "window_days": args.days, "count": 0, "items": []})
        save_json(CACHE, load_cache())
        return

    cache = load_cache()
    kept = []
    dropped = 0
    skipped_nongoods = 0
    skipped_by_title = 0
    truncated = False
    for i, r in enumerate(rows):
        if deadline and time.time() > deadline:
            truncated = True
            log("  已达时间预算 %ds，停止取详情（已抓 %d/%d 条，剩余下次继续）" % (
                args.max_seconds, i, len(rows)))
            break
        rid = str(r.get("id"))
        # 2026-12-31 用户口径：宁可不匹配也要抓进来，避免错过重大商机。
        # 原「标题命中排除词就跳过详情」会漏掉标题不含设备词的真实 IT 采购
        # （如「边缘算力…技术研究」），已取消该前置过滤，一律取详情按物资清单复核。
        # 工程/服务类仍跳过：标的类型是站点结构化字段，与标题措辞无关，
        # 设备采购不会标成工程，保留此过滤不产生漏单。
        if not args.no_detail and not args.all_types and r.get("itemType") != 1:
            skipped_nongoods += 1
            continue
        detail = cache.get(rid)
        if not args.no_detail and detail is None:
            detail = post(DETAIL_URL, {"id": rid})
            if detail is not None:
                cache[rid] = detail
            time.sleep(GAP)
        if not detail and not args.no_detail:
            log("  [skip] %s 详情取不到，本条跳过" % rid)
        kept.append(norm_item(row=r, detail=detail,
                              section=r.get("_section", "feizhao"),
                              col_name=r.get("_column", "采购公告")))
        if args.limit_details and i + 1 >= args.limit_details:
            log("  已达样本上限 %d，停止取详情" % args.limit_details)
            break

    # 判不出品类但取过详情的标「待确认」保留，不再丢弃（用户口径：宁可不匹配也要抓进来）
    for it in kept:
        if it["category"] in IT_CATS or it.get("is_result"):
            continue
        if it.get("items"):
            it["category"] = "待确认"
        else:
            dropped += 1
    it_items = [x for x in kept
                if x["category"] in IT_CATS or x["category"] == "待确认"]

    prev = {}
    if os.path.exists(OUT):
        try:
            prev = {x["id"]: x for x in json.load(open(OUT, encoding="utf-8")).get("items", [])}
        except Exception:
            prev = {}
    merged = dict(prev)
    # 完整跑（未设样本上限、未禁用详情）时，窗口内以本次判定为准：
    # 本次判为非 IT 的旧条目要剔除，否则归类修正后错误数据会一直留在库里。
    # 只有完整跑完窗口才允许剔除：预算用尽/样本上限时本轮没抓全，
    # 若照剔会把「这次没取到」误当成「已不该保留」，把历史条目删掉。
    if not args.limit_details and not args.no_detail and not truncated:
        w0 = start.strftime("%Y-%m-%d")
        w1 = end.strftime("%Y-%m-%d")
        keep = {x["id"] for x in it_items}
        for pid in list(merged.keys()):
            pd = merged[pid].get("publish_date") or ""
            if w0 <= pd <= w1 and pid not in keep:
                del merged[pid]
    for x in it_items:
        merged[x["id"]] = x
    items = sorted(merged.values(), key=lambda x: x.get("publish_time") or "", reverse=True)

    save_json(OUT, {
        "source": "zhongmei",
        "fetched_at": end.strftime("%Y-%m-%d %H:%M:%S"),
        "updated_at": end.strftime("%Y-%m-%d %H:%M:%S"),
        "window_days": args.days,
        "sections": "+".join(SECTIONS[s]["name"] for s in secs),
        "cols": args.cols,
        "truncated": truncated,
        "elapsed_seconds": int(time.time() - t0),
        "count": len(items),
        "items": items,
    })
    save_json(CACHE, cache)

    log("列表 %d 条（标题排除 %d 条 / 工程服务 %d 条）→ 取详情后判类，命中 IT 七类 %d 条入库，丢弃非 IT %d 条" % (
        len(rows), skipped_by_title, skipped_nongoods, len(it_items), dropped))
    for sec in secs:
        cnt = {}
        for x in it_items:
            if x.get("section") == sec:
                cnt[x.get("column")] = cnt.get(x.get("column"), 0) + 1
        log("  [%s] 命中分布：%s" % (
            SECTIONS[sec]["name"],
            "、".join("%s%d" % (k, v) for k, v in sorted(cnt.items())) or "0 条"))
    log("库内累计 %d 条，详情缓存 %d 条" % (len(items), len(cache)))
    for x in it_items[:8]:
        log("  %s | %s | %s | 截止=%s | 品牌=%s" % (
            x["publish_date"], x["category"], x["title"][:34], x["end_time"] or "未披露",
            x["brands"] or "未披露"))


if __name__ == "__main__":
    main()