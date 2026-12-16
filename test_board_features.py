# -*- coding: utf-8 -*-
import json, os, re, zipfile
ROOT=os.path.dirname(os.path.abspath(__file__))
DIST=os.path.join(ROOT,'dist')
app=open(os.path.join(ROOT,'static_src','app.js'),encoding='utf-8').read()
html=open(os.path.join(ROOT,'web','index.html'),encoding='utf-8').read()
css=open(os.path.join(ROOT,'web','extra.css'),encoding='utf-8').read()
exp=open(os.path.join(ROOT,'export_static.py'),encoding='utf-8').read()

checks=[]
def T(name,cond,detail=''):
 checks.append((name,bool(cond),detail))
 print(('PASS ' if cond else 'FAIL ')+name+((' | '+detail) if detail else ''))

zy=json.load(open(os.path.join(DIST,'data','zycg','list.json'),encoding='utf-8'))
zs=json.load(open(os.path.join(DIST,'data','zycg','status.json'),encoding='utf-8'))
po=json.load(open(os.path.join(DIST,'data','poly','list.json'),encoding='utf-8'))
dates={}
for it in zy['items']:
 d=(it.get('pub_date') or it.get('publish_date') or '')[:10]
 if d:dates[d]=dates.get(d,0)+1
T('status available_dates equals actual list dates',zs.get('available_dates')==dates,repr(zs.get('available_dates')))
T('date picker replaces native input','type="hidden" id="f-date"' in html and 'id="date-grid"' in html)
T('unavailable date disabled logic','unavailable' in app and 'disabled title="该日无公告"' in app)
T('picker notice keyword search UI','id="pick-notice-key"' in html and '搜索标题 / 采购公司 / 品牌 / 品类' in html)
T('picker search covers required fields','it.purchase_company' in app and 'it.brands' in app and 'it.category' in app)
T('official notice route verified string','https://mkt.zycg.gov.cn/mall-view/information/detail?noticeId=' in app)
T('official notice click binds and fallback','bindOriginalNoticeLinks' in app and 'window.location.href = url' in app)
T('poly cards pickable','plat === "zycg" || plat === "poly"' in app)
T('poly list exports pdf_path',all('pdf_path' in x for x in po['items']))
T('poly zip builds offline HTML','polyProjectHtml' in app and 'data/poly/detail/' in app and '项目附件.zip' in app)
T('calendar mobile CSS','.date-pop { position: fixed' in css and '.notice-search-row { flex-wrap: wrap' in css)
T('all zycg pdf paths exist',all((not x.get('has_pdf')) or os.path.isfile(os.path.join(DIST,x['pdf_path'].replace('/',os.sep))) for x in zy['items']))
T('poly selection has 31 active items',po.get('total')==31,str(po.get('total')))

# ---- 兵工阳光七采已下架：站点不再展示、不再采集 ----
T('nr nav button removed','data-plat="nr"' not in html and 'id="n-nr"' not in html)
T('nr platform meta removed','兵工阳光七采' not in app)
T('nr hash route disabled','h === "nr"' not in app)
T('nr renderer and data path removed','detailNr' not in app and 'data/nr/detail/' not in app)
T('nr card branch removed','plat === "nr"' not in app)
T('nr collector scripts deleted',not os.path.isfile(os.path.join(ROOT,'nr_collect.js')) and not os.path.isfile(os.path.join(ROOT,'nr_fetcher.py')))
T('nr data file deleted',not os.path.isfile(os.path.join(ROOT,'data','nr_items.json')))
T('nr not exported', 'def export_nr' not in exp and 'NR_JSON' not in exp)
T('nr dist artifacts absent',not os.path.isdir(os.path.join(DIST,'data','nr')))
T('nr data dir gone',not os.path.isdir(os.path.join(ROOT,'data','nr_raw')))
# 历史参与记录/客户档案里可能已存过 platform=nr，保留展示名以免显示成裸代码
T('record label kept for history','nr: "兵工七采"' in app)
T('cadence text restored for live platforms','每天 9/13/17/22 点自动更新' in app and 'local_chrome_login' not in app)

if not all(x[1] for x in checks):raise SystemExit(1)
print('%d/%d PASSED'%(len(checks),len(checks)))
