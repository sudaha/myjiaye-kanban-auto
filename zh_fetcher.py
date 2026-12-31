# -*- coding: utf-8 -*-
"""中国中化电子招投标平台（中化商务）公告采集。

接口都在 /noauth/ 下，实测免登：不需要 token、cookie、UA 或 Referer，POST 只需带
Content-Type: application/json（缺了报业务码 0000999）。实测 100+ 请求全部 HTTP 200，
无限流无验证码，pageSize 支持到 1000，所以能放进 GitHub CI 无人值守跑。

只采与产品线相关的公告（信创整机、服务器、网络、存储、基础软件）；不按关键词过滤
而抓全量会上千条，首屏数据体积不可接受。

明确不做：
- 不抓技术要求正文。免登详情里没有参数，正文只是公告 PDF，招标文件要注册缴费才能
  下载，所以本分区只做商机清单与截止提醒，不参与一键选型。
- 不入库代理机构/采购人个人手机号与邮箱，即便公告里公开写着。
"""
import base64
import json
import os
import re
import time
import urllib.request

BASE = "https://ebid.sinochemitc.com"
TRA = BASE + "/api/truelore-business-support/noauth/trans/trade"
TIME_URL = BASE + "/api/truelore-business-support/noauth/time/systemTime"
# 本机代理对部分站点不稳定，CI 也不需要代理：固定直连
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "zh_items.json")

# businessName 是 ES 分词模糊匹配："台式机"命中台式血压计、颚式破碎机，"交换机"命中
# 离子交换膜、切换阀，所以包含词之外必须配排除词。
KEYWORDS = [u"服务器", u"交换机", u"路由器", u"防火墙", u"计算机", u"笔记本", u"台式机",
            u"一体机", u"工作站", u"信创", u"存储", u"数据库", u"操作系统", u"信息化",
            u"机柜", u"打印机",
            # 2026-12-31 补召回：标题不含传统设备词的真实 IT 采购（算力/边缘计算/
            # 智能终端类），此前只搜传统词会整条漏掉，宁可不匹配也要抓进来。
            u"算力", u"边缘计算", u"智能终端", u"仪器仪表", u"云桌面", u"网络安全"]
INC = re.compile(u"交换机|路由器|防火墙|服务器|台式计算机|台式机|笔记本电脑|计算机|一体机|"
                 u"工作站|存储|机柜|UPS|不间断电源|操作系统|数据库|打印机|显示器|信息化|"
                 u"信创|信创|国产化")
# 「存储」会命中稀土矿的药剂存储罐、「计算机」会命中算力之外的机械件，这类必须点名排除，
# 否则品类下拉里会出现一看就不是我们能投的条目。
EXC = re.compile(u"交换膜|切换阀|血压计|血压仪|破碎机|减速机|磨机|离心机|阀|泵|轴承|钢丝绳|"
                 u"水泥|钢材|试剂|消泡剂|催化剂|煤|油|食堂|班车|车辆保险|绿化|保洁|物业|"
                 u"体检|培训班|印刷|办公桌|椅|存储罐|储罐|储槽|药剂|稀土|选矿")
NOTICE_TYPE = {1: u"采购公告", 2: u"变更公告", 3: u"中标候选人公示", 4: u"中标结果公告",
               5: u"异常公告"}
# 详情按公告类型分装在不同 VO 里，取第一个非空的
VO_KEYS = ["biddingNotice", "biddingChangeNotice", "bidCandidateAnnounce", "bidResultAnnounce",
           "tenderExceptionNotice", "singleSourceProcurementVo", "inviteLetterVo",
           "openingBidResultNoticeVo", "winContractForPlatFormVo", "inquiryNoticeDetailVo"]

CATS = [(u"终端整机", re.compile(u"台式计算机|台式机|笔记本电脑|笔记本|一体机|计算机终端|计算机|工作站")),
        (u"网络", re.compile(u"交换机|路由器|防火墙|无线|网络设备|上网行为|负载均衡")),
        (u"服务器", re.compile(u"服务器")),
        (u"存储", re.compile(u"存储|磁盘阵|备份")),
        (u"基础软件", re.compile(u"操作系统|数据库|中间件|虚拟化")),
        # 「信创设备采购」这类只写信创不写品目的，单独一档，避免被塞进基础软件后
        # 按终端品类筛不到
        (u"信创专项", re.compile(u"信创|信创|国产化")),
        (u"IT服务", re.compile(u"运维|维保|系统集成|信息化|平台建设|等级保护"))]


def http(url, body=None):
    """用 urllib 而不是 shell 出 curl：CI 是 Ubuntu，没有 curl.exe。
    该接口不校验 UA/Referer，只要 Content-Type 是 application/json 即可。"""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET",
                                 headers={"Content-Type": "application/json"})
    try:
        # 本机代理对部分站点是坏的，CI 上也没必要走代理，这里固定直连
        with OPENER.open(req, timeout=120) as r:
            return json.loads(r.read().decode("utf-8", "replace") or "{}")
    except Exception as e:
        print(u"[zh] 请求失败 %s: %s %s" % (url.split("?")[0][-40:], type(e).__name__, str(e)[:60]))
        return {}


def post(path, body):
    return http(TRA + path, body)


def server_ms():
    v = http(TIME_URL).get("data")
    if isinstance(v, int) and v > 10 ** 12:
        return v
    return int(time.time() * 1000)


def day(msv):
    if not isinstance(msv, (int, float)):
        return ""
    return time.strftime("%Y-%m-%d", time.localtime(msv / 1000.0))


def clock(msv):
    if not isinstance(msv, (int, float)):
        return ""
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(msv / 1000.0))


def category(title):
    for name, pat in CATS:
        if pat.search(title):
            return name
    return u"其他"


def detail_of(tid, nt):
    j = http(TRA + "/getDetail?id=%s&noticeType=%s" % (tid, nt))
    if not j.get("success"):
        return {}
    data = j.get("data")
    if isinstance(data, str):
        try:
            data = json.loads(base64.b64decode(data).decode("utf-8", "replace"))
        except Exception:
            return {}
    if not isinstance(data, dict):
        return {}
    for k in VO_KEYS:
        if isinstance(data.get(k), dict) and data[k]:
            return data[k]
    return {}


def load_old():
    if not os.path.isfile(OUT):
        return {}
    try:
        with open(OUT, "rb") as fh:
            old = json.loads(fh.read().decode("utf-8"))
    except Exception:
        return {}
    return dict((str(x.get("id")), x) for x in (old.get("items") or []) if x.get("id"))


def main():
    window_days = int(os.environ.get("ZH_WINDOW_DAYS", "180"))
    want_detail = os.environ.get("ZH_NO_DETAIL", "") != "1"
    now = server_ms()
    start = now - window_days * 86400000
    print(u"[zh] 服务器时间 %s，窗口 %d 天" % (clock(now), window_days))

    found = {}
    for kw in KEYWORDS:
        rows = []
        # pageSize 实测支持 1000；取到 3 页就停，避免个别高频词把窗口撑爆
        for page in range(1, 4):
            d = post("/pageEs", {"pageNum": page, "pageSize": 1000, "tradePattern": "",
                                 "noticeType": None, "businessName": kw, "purchaseMode": "",
                                 "purchasePatternId": "", "purchaseProjectType": "",
                                 "releaseStartTime": start, "releaseEndTime": now})
            batch = ((d.get("data") or {}).get("list")) or []
            rows.extend(batch)
            if len(batch) < 1000:
                break
        kept = 0
        for r in rows:
            name = (r.get("businessName") or "").strip()
            url = r.get("originalUrl") or ""
            if not name or "lxhg.com" in url:
                continue          # 鲁西专区是另一套接口的化工比价单，外链走人
            if not INC.search(name) or EXC.search(name):
                continue
            kept += 1
            rid = str(r.get("id"))
            if rid in found:
                found[rid]["kw"].append(kw)
                continue
            nt = r.get("noticeType")
            found[rid] = {
                "id": rid,
                "platform": "zh",
                "title": name,
                "notice_type": nt,
                "notice_type_name": NOTICE_TYPE.get(nt, u"其他公告"),
                "column": r.get("tradePatternName") or u"未标注",
                "project_type": r.get("purchaseProjectTypeName") or "",
                "purchase_mode": r.get("purchaseName") or "",
                "project_name": r.get("purchaseProjectName") or "",
                "section_name": r.get("bidSectionName") or "",
                "project_code": r.get("purchaseProjectCode") or "",
                "tenderer": r.get("tendererName") or "",
                "agency": r.get("tenderAgencyName") or "",
                "publish_date": clock(r.get("releaseTime")),
                "pub_date": day(r.get("releaseTime")),
                "bid_end": clock(r.get("bidEndTime")),
                "doc_get_end": clock(r.get("tenderDocGetEndTime")),
                "registration_end": clock(r.get("registrationEndTime")),
                "source_url": url or (BASE + "/web-portal/#/trade-info-detail?id=%s&noticeType=%s"
                                      "&publishStatus=1" % (rid, nt)),
                "is_end": 0 if isinstance(r.get("bidEndTime"), (int, float))
                          and r["bidEndTime"] >= now else 1,
                "category": category(name),
                "it_hint": True,
                "kw": [kw],
            }
        print(u"[zh]   %-5s 返回 %4d 命中 %3d" % (kw, len(rows), kept))

    items = list(found.values())
    if want_detail:
        todo = [x for x in items if x["is_end"] == 0 or x["pub_date"] >= day(now - 30 * 86400000)]
        print(u"[zh] 补详情 %d 条（只取在投与近 30 天）" % len(todo))
        for x in todo:
            dv = detail_of(x["id"], x["notice_type"])
            if not dv:
                x["detail_ready"] = False
                continue
            x["detail_ready"] = True
            x["agency"] = x["agency"] or (dv.get("tenderAgencyName") or "")
            x["tenderer"] = x["tenderer"] or (dv.get("tendererName") or "")
            x["organize_form"] = dv.get("tenderOrganizeFormName") or ""
            x["purchase_pattern"] = dv.get("purchasePatternName") or ""
            x["clarify_end"] = clock(dv.get("clarifyEndTime"))
            x["doc_get_start"] = clock(dv.get("tenderDocGetStartTime"))
            x["registration_start"] = clock(dv.get("registrationStartTime"))
            price = dv.get("reckonPrice")
            x["budget"] = price if isinstance(price, (int, float)) and price > 0 else None
            pdfs = []
            for f in (dv.get("signatureFileDtoList") or []):
                if isinstance(f, dict) and (f.get("fileName") or "").strip():
                    pdfs.append({"name": f["fileName"].strip()})
            x["attachments"] = pdfs
            x["sections"] = [s.get("bidSectionName") for s in (dv.get("bidSectionList") or [])
                             if isinstance(s, dict) and s.get("bidSectionName")]

    old = load_old()
    merged = dict(old)
    merged.update(dict((x["id"], x) for x in items))
    keep = []
    for x in merged.values():
        title = x.get("title") or ""
        # 排除词或分类口径改了，库里的老条目也要重新过一遍，否则脏条目会一直留着
        if not INC.search(title) or EXC.search(title):
            continue
        x["category"] = category(title)
        if x.get("is_end") == 0 or (x.get("pub_date") or "") >= day(start):
            keep.append(x)
    keep.sort(key=lambda x: x.get("publish_date") or "", reverse=True)
    doc = {"updated_at": clock(now), "platform": "zh", "platform_name": u"中化招投标",
           "window_days": window_days, "total": len(keep), "items": keep}
    if not os.path.isdir(os.path.dirname(OUT)):
        os.makedirs(os.path.dirname(OUT))
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=1)

    live = len([x for x in keep if x.get("is_end") == 0])
    import collections
    types = collections.Counter(x.get("notice_type_name") for x in keep)
    print(u"[zh] 入库 %d 条（进行中 %d）→ %s" % (len(keep), live, OUT))
    print(u"[zh] 类型分布 " + u" / ".join(u"%s %d" % (k, v) for k, v in types.most_common()))


if __name__ == "__main__":
    main()
