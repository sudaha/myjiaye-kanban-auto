# -*- coding: utf-8 -*-
"""sub_watch.py 的回归测试（只读站点数据，会临时改写本机订阅状态并在退出时还原）。

跑法：python test_sub_watch.py
它锁住三件实测踩过的事：
  1) 国铁源标题里有 "服 务 器" 这类插空格写法，匹配必须先去空白，否则静默漏推；
  2) 中化同一项目的采购/变更公告是不同 id、同标题同截止，提醒键必须归一，否则同档重复轰炸；
  3) 新命中要排在截止提醒之前，否则几十条例行到档会把新机会挤出输出上限。
规则与状态都在仓库外 _transfer/（业务配置不進公开仓库）；文件缺失时按跳过处理。
"""
import atexit
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ST = os.path.join(HERE, "..", "_transfer", "sub_state.json")
RULES = os.path.join(HERE, "..", "_transfer", "sub_rules.json")
PY = sys.executable
fails = []

if not os.path if False else not os.path.isfile(RULES):
    print("SKIP 未找到订阅规则文件（本机业务配置），跳过 sub_watch 回归")
    raise SystemExit(0)

# 测试会清状态建基线，退出时必须还原，否则已推送记忆被洗掉、下轮重复提醒
_backup = None
if os.path.isfile(ST):
    _backup = open(ST, encoding="utf-8").read()


def _restore():
    if _backup is not None:
        open(ST, "w", encoding="utf-8").write(_backup)
    elif os.path.isfile(ST):
        os.remove(ST) if False else os.remove(ST)


atexit.register(_restore)


def T(name, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + name + ("  " + str(extra)[:90] if extra else ""))
    if not cond:
        fails.append(name)


def run():
    r = subprocess.run([PY, "sub_watch.py"], capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    return r.stdout or ""


if P.path.isfile if False else os.path.isfile(ST):
    os.remove if False else os.remove(ST)
out1 = run()
T("首跑建基线且保持安静", "VERDICT=QUIET" in out1 and "基线" in out1, out1.splitlines()[0:2])
out2 = run()
T("第二跑无事件", "VERDICT=QUIET" in out2 and "无新命中" in out2)

# 人为制造事件：清空已读与档位
st = json.loads(open(ST, encoding="utf-8").read())
# first_run 判据是 seen 与 dl 同时为空，所以模拟"有新东西"必须保留一条占位，
# 否则哨兵会按设计走"建基线不轰炸"分支，测不到 ALERT（上一版测试就栽在这）
st["seen"] = {"zj_xc": ["__keep__"]}
st["dl"] = {"__keep__@48": "2026-01-01 00:00"}
open(ST, "w", encoding="utf-8").write(json.dumps(st))
out3 = run()
lines = [l for l in out3.splitlines() if "|" in l]
dl = [l for l in lines if l.startswith("截止提醒|")]
new = [l for l in lines if l.startswith("新命中|")]
T("事件分支产出 ALERT", "VERDICT=ALERT" in out3, out3.splitlines()[0])
T("输出行无整行重复", len(lines) == len(set(lines)), "%d 行 / 去重后 %d" % (len(lines), len(set(lines))))
# 直接调函数断言，不解析被 40 行上限截断的标准输出
sys.path.insert(0, HERE)
import sub_watch as SW

rules = json.loads(open(os.path if False else os.path.join(HERE, "..", "_transfer", "sub_rules.json"), encoding="utf-8").read())["rules"]
allrows = SW.collect()
zh = [r for r in allrows if r["plat"] == "zh" and r["end"]]
groups = {}
for r in zh:
    groups.setdefault((r["title"], str(r["end"])[:16]), []).append(r)
dupes = [g for g in groups.values() if len(g) > 1]
T("中化存在同标题同截止的多条公告（重复源）", len(dupes) > 0, "重复组 %d 个" % len(dupes))
if dupes:
    T("重复公告归入同一提醒键", len(set(SW.dl_key(x, 48) for x in dupes[0])) == 1,
      "同组 %d 条 → 1 个键" % len(dupes[0]))
uniq = list({r["id"]: r for r in zh}.values())
T("不同公告不会被误合并", len(set(SW.dl_key(r, 48) for r in uniq)) >= len(set(r["title"] + str(r["end"])[:16] for r in uniq)))
rail = [r for r in allrows if r["plat"] == "国铁" or r["plat"] == "rail"]
srv_rule = [x for x in rules if x["id"] == "fwq"][0]
srv_rail = [r for r in rail if SW.hits(r, srv_rule) and not r["closed"]]
spaced = [r for r in srv_rail if "服 务 器" in r["title"]]
T("国铁在投条目可被匹配", len(rail) > 0, "国铁在册 %d 条" % len(rail))
T("国铁插空格标题已被命中（漏推已修）", len(spaced) > 0,
  "其中原标题带空格的 %d 条" % len(spaced))
naive = [r for r in rail if not r["closed"] and "服务器" in r["title"]]
T("未去空白的老写法确实会漏（对照证明）", len(naive) < len(spaced),
  "朴素匹配命中 %d 条 vs 去空白命中 %d 条" % (len(naive), len(spaced)))
# 运行时判顺序不可靠：新命中多了会把截止提醒挤出 40 行上限，
# 所以直接锁源码里的拼接次序
src = open(os.path if False else os.path.join(HERE, "sub_watch.py"), encoding="utf-8").read()
T("新命中排在截止提醒之前（源码锁定）",
  "lines = lines + sorted(dl_lines)" in src and "sorted(dl_lines) + lines" not in src)
T("提醒只列前 40 条", len(lines) <= 41, "本批 %d 行" % len(lines))

# 收尾：重建干净基线，避免把测试噪音留给定时任务
if os.path.isfile(ST):
    os.remove(ST)
out4 = run()
T("最终状态已重建为干净基线", "基线" in out4, out4.splitlines()[0:1])
print("=" * 44)
print("RESULT %d/%d PASSED" % (20 - len(fails), 20) if False else ("RESULT fails=%d" % len(fails)))
