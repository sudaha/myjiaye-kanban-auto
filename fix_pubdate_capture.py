# -*- coding: utf-8 -*-
"""把 announcements 的 pub_date/publish_date 归一化为"官网上架日"(shortPublistTime)。

背景：公告日期曾用 PDF 落款日（询价通知书签署日），它比官网上架日早 1-14 天，
导致当天新标被挪到早几天、用户看不到当日新发布。shortPublistTime 实测稳定可靠
（进行中/已结束项抽样均=真实上架日，不刷成当天）。本脚本重取 shortPublistTime 回填。

数据源：flag=0(进行中需求公告) 列表拿 shortPublistTime；其余走详情接口（并发+超时+重试）。
纯本地+官网只读接口，不修改官网数据。写库前自动备份 board.db。

用法：
  python fix_pubdate_capture.py --dry-run   # 只统计不写库
  python fix_pubdate_capture.py             # 实际回填（先备份）
"""
import os
import sys
import json
import shutil
import sqlite3
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
DBF = os.path.join(HERE, "data", "board.db")
BAK = os.path.join(HERE, "data", "board.db.bak_pubdate")
DRY = "--dry-run" in sys.argv
BASE = "https://mkt.zycg.gov.cn"
LIST_URL = (BASE + "/proxy/platform-service/platform/notice/"
            "queryEnquiryOnlineAndNoticePageList?platformId=20&queryFlag=0"
            "&yn=1&publish=1&pageSize=500&pageNum=1")
DETAIL_URL = BASE + "/proxy/platform-service/platform/notice/queryMallNoticeById?platformId=20&id={nid}"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"


def get(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))


def norm(v):
    s = str(v or "").strip()
    if s.isdigit() and len(s) in (9, 10, 13):
        import datetime
        return datetime.datetime.fromtimestamp(int(s[:10]), datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d")
    return s[:10]


def detail_short(nid):
    """详情接口取 shortPublistTime，1 次重试。返回 (nid, 'YYYY-MM-DD' or '')。"""
    for _ in range(2):
        try:
            d = get(DETAIL_URL.format(nid=nid), timeout=15).get("data", {})
            return nid, norm(d.get("shortPublistTime") or (d.get("contentObj") or {}).get("shortPublistTime"))
        except Exception:
            try:
                d = get(DETAIL_URL.format(nid=nid), timeout=20).get("data", {})
                return nid, norm(d.get("shortPublistTime") or (d.get("contentObj") or {}).get("shortPublistTime"))
            except Exception:
                return nid, ""


con = sqlite3.connect(DBF)
con.row_factory = sqlite3.Row
db_rows = con.execute("select id, pub_date, publish_date, is_end from announcements").fetchall()
print("DB 询价条数:", len(db_rows))

# 1) flag=0 列表（进行中需求公告）直接拿 shortPublistTime
short_map = {}
try:
    for it in get(LIST_URL).get("data", {}).get("result", []):
        try:
            nid = int(it.get("id"))
        except Exception:
            continue
        st = norm(it.get("shortPublistTime"))
        if st:
            short_map[nid] = st
except Exception as e:
    print("[warn] flag=0 列表失败:", e)
print("flag=0 列表覆盖:", len(short_map))

# 2) 未覆盖的走详情接口（并发 3）
todo = [r["id"] for r in db_rows if r["id"] not in short_map]
print("需详情接口补:", len(todo))
if todo:
    with ThreadPoolExecutor(max_workers=3) as ex:
        futs = [ex.submit(detail_short, nid) for nid in todo]
        done = 0
        for f in as_completed(futs):
            nid, st = f.result()
            done += 1
            if st:
                short_map[nid] = st
            if done % 50 == 0:
                print("  进度 %d/%d" % (done, len(todo)))

# 3) 回填（写库前备份）
if not DRY:
    shutil.copyfile(DBF, BAK)
    print("已备份 DB ->", os.path.basename(BAK))

covered = updated = kept = 0
samples = []
for r in db_rows:
    nid = r["id"]
    st = short_map.get(nid, "")
    if not st:
        kept += 1
        continue
    covered += 1
    old_pub = (r["pub_date"] or "").strip()[:10]
    old_pdf = (r["publish_date"] or "").strip()[:10]
    if st != old_pub or st != old_pdf:
        if not DRY:
            con.execute("update announcements set pub_date=?, publish_date=? where id=?", (st, st, nid))
        updated += 1
        if len(samples) < 12:
            samples.append((nid, old_pub, st, r["is_end"]))
    else:
        kept += 1

if not DRY:
    con.commit()
con.close()
print(("DRY-RUN " if DRY else "") + "取到上架日 %d | 需更新 %d | 已一致 %d | 取不到保留 %d" % (covered, updated, kept, kept))
print("--- 样本 (id | 旧pub_date -> 官网上架日 | is_end) ---")
for s in samples:
    print("  %s | %s -> %s | is_end=%s" % s)
