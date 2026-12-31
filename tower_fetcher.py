# -*- coding: utf-8 -*-
"""中国铁塔电子采购平台（ebid.chinatowercom.cn）采购公告采集。

契约来源：_diag/tower_recon.py / tower_probe.py / tower_probe2.py
（2026-12-31 只读侦察，逐字段匿名实测，不需要 token / Cookie / UKey）。

站点事实（均为实测，不是推断）：
  1. 列表走全文检索 POST /inteligentsearch/rest/esinteligentsearch/getFullTextDataNew
     请求体 token:"" 即可匿名取数；pn 是偏移量（pageIndex*pageSize），rn 是每页条数。
  2. 栏目号 categorynum：003001 采购公告 / 003002 变更公告 / 003003 候选人公示 /
     003004 采购结果公示 / 003005 采购项目预公示。
  3. 列表与详情均无结构化金额字段，预算/限价写在正文「最高限价…元」，靠正则解析；
     解析不到就留空，绝不编造。截止时间同理写在正文「响应文件递交截止时间…」。
  4. 服务端 wd 关键词过滤可用（与中煤不同），但命中是分词匹配，所以本地仍按
     央采/国铁同一套关键词二次判类，只保留 IT 硬件。
  5. 详情页是静态 HTML，正文在 .ewb-article-info 内；附件名在正文末尾。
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

BASE = "https://ebid.chinatowercom.cn"
LIST_URL = BASE + "/inteligentsearch/rest/esinteligentsearch/getFullTextDataNew"
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
OUT = os.path.join(DATA, "tower_items.json")
CACHE = os.path.join(DATA, "tower_details.json")

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36")
HEADERS = {
    "Content-Type": "application/json;charset=utf-8",
    "Accept": "application/json, text/plain, */*",
    "User-Agent": UA,
    "Origin": BASE,
    "Referer": BASE + "/zgtt/gggs/003001/detailpage.html",
}
GAP = 1.5          # 列表节流；详情页另设间隔，避免给站点造成压力
DETAIL_GAP = 1.0
BACKOFF = 20.0

# 栏目号与名称（页面左侧菜单原文 + 接口返回的 categorynum 双向核对）
COLS = {
    "003001": "采购公告",
    "003002": "变更公告",
    "003003": "候选人公示",
    "003004": "采购结果公示",
    "003005": "采购项目预公示",
}
# 结果类（候选人/结果/失败/终止）不是可参与商机，与中化/中煤口径一致
RESULT_COLS = ("候选人公示", "采购结果公示")
# 用户口径：与央采/国铁一致，只要 IT 硬件
IT_CATS = ("服务器", "存储", "视频会议", "打印机", "网络安全", "网络", "计算机")
# 服务端分词命中宽泛，必须本地排除工程/施工/运维等非目标品类
NOT_IT = ("光伏", "施工", "管道", "保险", "绿化", "装修", "改造", "土建", "土建工程",
          "监控运维", "维护服务", "巡检", "基站", "铁塔安装", "代维", "储能", "充电桩",
          "充电站", "箱变", "变电站", "电缆", "光缆", "空调", "消防", "物业", "保洁",
          "涝区", "水利", "宜居", "老旧小区", "信号覆盖", "传输测试", "鸟类监测",
          "企业形象", "宣传服务", "媒体", "保险采购", "公众责任")


def log(msg):
    print("[tower] %s" % msg, flush=True)


def post(url, payload, tries=3):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    last = None
    for i in range(tries):
        req = urllib.request.Request(url, data=body, headers=HEADERS, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                raw = r.read().decode("utf-8", "replace")
            return json.loads(raw)
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                log("限流 %s，退避 %ss" % (e.code, BACKOFF))
                time.sleep(BACKOFF)
            else:
                last = e
                time.sleep(3)
        except Exception as e:
            last = e
            time.sleep(3)
    log("请求失败 %s" % last)
    return None


def get_html(url, tries=3):
    last = None
    for i in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": BASE + "/"})
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            last = e
            time.sleep(2)
    log("详情取页失败 %s" % last)
    return ""


def strip_tags(s):
    s = re.sub(r"(?is)<(script|style).*?</\1>", " ", s or "")
    # 检索结果标题带高亮 <em>，直接替换成空格会把词拆断（「算力 服务器」），
    # 必须先无缝剥离行内高亮标签，再处理其余标签。
    s = re.sub(r"(?i)</?(em|span|font|b|strong)[^>]*>", "", s or "")
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    s = re.sub(r"[ \t\u3000]+", " ", html.unescape(s)).strip()
    # 高亮标签常嵌套（<em><span>算 力</span></em>），剥标签后中文词会被空格拆断，
    # 落盘前统一合并中文字符之间的空白，避免标题出现「算 力」「信创 服务器」。
    return re.sub(r"(?<=[\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])", "", s)


def search(cat, wd="", pn=0, rn=50, days=90):
    """全文检索。pn 为偏移量，time 用 infodate 时间窗。"""
    cond = [
        {"fieldName": "categorynum", "equal": cat, "isLike": True, "likeType": 2},
        {"fieldName": "isonlydetailshow", "notequal": "1", "isLike": True, "likeType": 2},
    ]
    time_cond = None
    if days:
        end = dt.datetime.now()
        start = end - dt.timedelta(days=days)
        time_cond = [{"fieldName": "infodate",
                      "startTime": start.strftime("%Y-%m-%d %H:%M:%S"),
                      "endTime": end.strftime("%Y-%m-%d %H:%M:%S")}]
    payload = {
        "token": "", "pn": pn, "rn": rn, "sdt": "", "edt": "", "wd": wd,
        "inc_wd": "", "exc_wd": "", "fields": "title", "cnum": "001",
        "sort": '{"webdate":0}', "ssort": "title", "cl": 500, "terminal": "",
        "condition": cond, "time": time_cond, "highlights": "title",
        "statistics": None, "unionCondition": None, "accuracy": "",
        "noParticiple": "", "searchRange": None, "isBusiness": "1",
    }
    d = post(LIST_URL, payload)
    res = (d or {}).get("result")
    if isinstance(res, str):
        try:
            res = json.loads(res)
        except Exception:
            res = {}
    return res or {}


# 关键词召回：服务端分词命中较宽，逐个关键词拉取后本地再判类
SEARCH_WORDS = ("服务器", "交换机", "路由器", "存储", "防火墙", "台式机", "笔记本",
                "计算机", "一体机", "工作站", "云桌面", "信创", "算力", "终端",
                "打印机", "复印", "视频会议", "网络安全", "光模块", "堡垒机")


def categorize(title, content=""):
    """与央采/国铁同一套八类关键词；输入 = 标题 + 正文采购范围段。"""
    text = (title or "") + " " + (content or "")[:1200]
    if any(k in text for k in NOT_IT):
        return "其他"
    if "服务器" in text or "计算节点" in text or "节点设备" in text:
        return "服务器"
    if any(k in text for k in ("统一存储", "磁盘阵列", "网络存储", "对象存储", "NAS", "SAN存储")):
        return "存储"
    if any(k in text for k in ("视频会议", "音频系统")):
        return "视频会议"
    if any(k in text for k in ("打印", "复印", "多功能一体机")):
        if not any(k in text for k in ("打印纸", "复印纸", "标签纸", "色带", "硒鼓", "墨盒", "碳粉", "耗材")):
            return "打印机"
    if any(k in text for k in ("防火墙", "WAF", "零信任", "堡垒机", "加密网关", "安全网关",
                               "入侵检测", "入侵防御", "态势感知")):
        return "网络安全"
    if any(k in text for k in ("交换机", "路由器", "无线AP", "负载均衡", "光模块")):
        return "网络"
    if any(k in text for k in ("台式计算机", "台式电脑", "台式机", "笔记本电脑",
                               "便携式计算机", "图形工作站", "云桌面", "瘦客户机",
                               "信创终端", "信创整机", "工业计算机", "工控机", "办公终端")):
        return "计算机"
    # 铁塔特有：算力/边缘计算/智能终端中试类采购，标题与正文都不含传统设备词，
    # 但采购范围明确是服务器/终端/仪器仪表，属用户「严格 IT 硬件」口径内。
    if any(k in text for k in ("算力", "边缘计算", "边缘网关", "边缘服务器", "GPU",
                               "智能终端", "通用终端", "测试仪器", "仪器仪表",
                               "频谱分析仪", "示波器", "逻辑分析仪", "信号发生器")):
        return "计算机"
    return "其他"


# 正文里「截止时间」首次出现常是资格条款干扰句（「…尚未出具事故责任认定报告的…」），
# 必须锚定「为：」之后紧跟的日期，否则会解析到错误时间。实测样本验证通过。
DEADLINE_PATS = (
    r"(?:响应文件递交截止时间|响应截止时间|投标文件递交截止时间|报价截止时间|递交截止时间)"
    r"[^。]{0,60}?为[：:]\s*[【\[]?\s*"
    r"(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*\d{1,2}\s*[时:]\s*\d{1,2})",
    r"(?:响应文件递交截止时间|响应截止时间|报价截止时间|递交截止时间)"
    r"[^。]{0,60}?为[：:]\s*[【\[]?\s*(\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})",
)
# 正文数字常被排版空格拆断（如「1,222,600.00元」「540, 000.00元」），先去空格再取数
LIMIT_RE = re.compile(r"最高(?:响应)?限价[^。]{0,300}")
NUM_RE = re.compile(r"(\d[\d,]*\.?\d*)\s*(万元|元)")


def squash_digits(txt):
    """铁塔正文排版会把数字拆断（「202 7 年」「120万 元」「540, 000.00元」）。
    只在数字/日期单位上下文里合并被空格拆开的数字，避免破坏正文其他内容。
    """
    s = txt
    # 数字之间的空格（含千分位逗号后的空格）
    s = re.sub(r"(?<=\d)[ \u3000]+(?=\d)", "", s)
    # 数字与中文日期/金额单位之间的空格
    s = re.sub(r"(?<=\d)[ \u3000]+(?=[年月日时分万元])", "", s)
    # 单位后的空格（「09时 30分」）
    s = re.sub(r"(?<=[年月日时])[ \u3000]+(?=\d)", "", s)
    # 「万 元」这类单位内部被拆开的空格
    s = re.sub(r"(?<=万)[ \u3000]+(?=元)", "", s)
    return s


def parse_deadline(txt):
    txt = squash_digits(txt)
    for p in DEADLINE_PATS:
        m = re.search(p, txt)
        if m:
            s = re.sub(r"\s+", "", m.group(1))
            if "年" in s:
                mm = re.match(r"(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2})[时:](\d{1,2})", s)
                if mm:
                    return "%s-%02d-%02d %02d:%02d" % tuple(int(x) for x in mm.groups())
            else:
                return s[:16]
    return ""


def parse_limit(txt):
    """多标包取最高限价；解析不到留空，绝不编造。"""
    txt = squash_digits(txt)
    m = LIMIT_RE.search(txt)
    if not m:
        return None, ""
    seg = re.sub(r"(?<=\d)[,，\s]+(?=\d)", "", m.group(0))
    vals = []
    for num, unit in NUM_RE.findall(seg):
        try:
            v = float(num.replace(",", ""))
        except Exception:
            continue
        if unit == "万元":
            v *= 10000
        vals.append(v)
    if not vals:
        return None, m.group(0)[:200]
    return max(vals), m.group(0)[:200]


def parse_detail(h):
    """正文在 .ewb-trade-info；附件名在正文末尾「附件： xxx.pdf」。"""
    m = re.search(r'(?s)<div class="ewb-trade-info">(.*?)</div>\s*(?:<div class="ewb-|</div>)', h)
    body = m.group(1) if m else ""
    if not body:
        m2 = re.search(r'(?s)<div class="ewb-trade-info">(.*)', h)
        body = m2.group(1) if m2 else ""
    txt = strip_tags(body)
    title = ""
    mt = re.search(r'(?s)<div class="ewb-trade-title">(.*?)</div>', h)
    if mt:
        title = strip_tags(mt.group(1))
    limit, limit_raw = parse_limit(txt)
    attach = re.findall(r"附件[：:]\s*([^\n]{0,200}?\.(?:pdf|xlsx|xls|docx|doc|zip))", txt, re.I)
    org = ""
    mo = re.search(r"(?:采购人|招标人)[：:]\s*([^，。；\s]{2,40})", txt)
    if mo:
        org = mo.group(1).strip()
    return {"title": title, "content_text": txt, "end_time": parse_deadline(txt),
            "budget_amount": limit, "limit_raw": limit_raw,
            "org_name": org, "attachments": attach, "has_detail": bool(txt)}


def load_json(p, default):
    if os.path.isfile(p):
        try:
            with open(p, "rb") as f:
                return json.loads(f.read().decode("utf-8"))
        except Exception:
            return default
    return default


def collect(days=90, max_pages=6, max_detail=120):
    """按关键词召回 → 本地判类 → 取详情 → 落盘。

    只保留 IT 硬件（用户口径同央采/国铁）；结果类公示按栏目号标记，
    与中化/中煤一致，作为情报保留但不算可参与商机。
    """
    seen = {}
    for cat, cname in COLS.items():
        for wd in SEARCH_WORDS:
            res = search(cat, wd=wd, pn=0, rn=50, days=days)
            total = res.get("totalcount") or 0
            if not total:
                continue
            pages = min(max_pages, (total + 49) // 50)
            for pg in range(pages):
                if pg:
                    res = search(cat, wd=wd, pn=pg * 50, rn=50, days=days)
                for r in (res.get("records") or []):
                    rid = r.get("id") or r.get("infoid")
                    if not rid or rid in seen:
                        continue
                    seen[rid] = r
            time.sleep(GAP)
    log("召回 %d 条候选" % len(seen))

    old = load_json(OUT, {"items": []})
    old_ids = {x.get("id") for x in (old.get("items") or [])}
    cache = load_json(CACHE, {})

    items, new_detail = [], 0
    for rid, r in seen.items():
        title = strip_tags(r.get("title") or r.get("customtitle") or "")
        url = r.get("linkurl") or ""
        if url.startswith("/"):
            url = BASE + url
        cat = categorize(title)
        is_result = COLS.get(r.get("categorynum") or "", "") in RESULT_COLS
        # 标题判类只是初筛：铁塔很多 IT 采购标题不含设备词（如「边缘算力…技术研究」
        # 「智能终端中试平台」），必须取正文按采购范围复核，否则会漏掉真实商机。
        # 这些条目已被关键词召回命中，取详情的成本可接受。
        full = BASE + "/zgtt" + (r.get("linkurl") or "") if (r.get("linkurl") or "").startswith("/gggs") else url
        h = get_html(full)
        time.sleep(DETAIL_GAP)
        d = parse_detail(h)
        cat2 = categorize(title, d.get("content_text") or "")
        if cat2 in IT_CATS:
            cat = cat2
        # 2026-12-31 用户口径：宁可不匹配也要抓进来，避免错过重大商机。
        # 取过详情仍判不出品类的，标「待确认」保留上站，不再丢弃。
        if cat not in IT_CATS and not is_result:
            cat = "待确认"
        key = rid
        if key not in cache and new_detail < max_detail:
            cache[key] = d
            new_detail += 1
        dd = cache.get(key) or d
        items.append({
            "id": rid,
            "title": title,
            "url": full,
            "org_name": d.get("org_name") or r.get("syscategory") or "中国铁塔股份有限公司",
            "publish_date": (r.get("infodate") or "")[:10],
            "publish_time": r.get("infodate") or "",
            "category": cat if cat in IT_CATS else ("其他" if is_result else "待确认"),
            "brands": "",
            "end_time": d.get("end_time") or "",
            "budget_amount": d.get("budget_amount"),
            "limit_raw": d.get("limit_raw") or "",
            "business_code": "",
            "column": COLS.get(r.get("categorynum") or "", ""),
            "is_result": is_result,
            "has_detail": bool(d.get("has_detail")),
            "attachments": d.get("attachments") or [],
            "content_text": d.get("content_text") or "",
        })
    items.sort(key=lambda x: x.get("publish_date") or "", reverse=True)
    payload = {
        "platform": "tower",
        "last_fetch": dt.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "window_days": days,
        "items": items,
    }
    os.makedirs(DATA, exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    with open(CACHE, "w", encoding="utf-8", newline="\n") as f:
        json.dump(cache, f, ensure_ascii=False)
    log("入库 %d 条（IT %d / 结果类 %d）；新增详情 %d；库内详情缓存 %d"
        % (len(items), sum(1 for x in items if x["category"] in IT_CATS),
           sum(1 for x in items if x["is_result"]), new_detail, len(cache)))
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=90)
    ap.add_argument("--max-pages", type=int, default=6)
    ap.add_argument("--max-detail", type=int, default=120)
    args = ap.parse_args()
    args_days = args.days
    collect(days=args_days, max_pages=args.max_pages, max_detail=args.max_detail)


if __name__ == "__main__":
    main()