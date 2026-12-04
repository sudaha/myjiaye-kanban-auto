# -*- coding: utf-8 -*-
"""把 announcements.pub_date 从"抓取当天/上架日"归一化为"实际发标日期"(publish_date)。

背景：旧口径 pub_date=首次入库抓取日，导致"当天未抓、次日入库"的公告默认成次日，
让用户误以为是新发标。publish_date 已优先取询价通知书 PDF 落款日（验证 82/82 准确），
故直接用 publish_date 前 10 位回填 pub_date。纯离线 DB 更新，不发任何网络请求。

用法：
  python fix_pubdate_capture.py --dry-run   # 只统计不写库
  python fix_pubdate_capture.py             # 实际回填
"""
import os
import sys
import sqlite3

HERE = os.path.dirname(os.path.abspath(__file__))
DBF = os.path.join(HERE, "data", "board.db")
DRY = "--dry-run" in sys.argv


def norm(d):
    """'YYYY-MM-DD HH:MM' / 'YYYY.MM.DD' -> 'YYYY-MM-DD'；空/异常返回 ''。"""
    s = (d or "").strip()[:10].replace(".", "-")
    return s


con = sqlite3.connect(DBF)
con.row_factory = sqlite3.Row
rows = con.execute(
    "select id, pub_date, publish_date from announcements "
    "where publish_date is not null and publish_date != ''"
).fetchall()

updated = nochange = 0
samples = []
for r in rows:
    new_d = norm(r["publish_date"])
    old_d = (r["pub_date"] or "").strip()[:10]
    if new_d and new_d != old_d:
        if not DRY:
            con.execute("update announcements set pub_date=? where id=?", (new_d, r["id"]))
        updated += 1
        if len(samples) < 8:
            samples.append((r["id"], old_d, new_d))
    else:
        nochange += 1

con.commit()
con.close()
print(("DRY-RUN " if DRY else "") + "应更新 %d 条 | 已一致 %d 条" % (updated, nochange))
for nid, old_d, new_d in samples:
    print("  %s | %s -> %s" % (nid, old_d, new_d))
