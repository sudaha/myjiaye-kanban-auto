# -*- coding: utf-8 -*-
import json, os, re, zipfile
ROOT=os.path.dirname(os.path.abspath(__file__))
DIST=os.path.join(ROOT,'dist')
app=open(os.path.join(ROOT,'static_src','app.js'),encoding='utf-8').read()
html=open(os.path.join(ROOT,'web','index.html'),encoding='utf-8').read()
css=open(os.path.join(ROOT,'web','extra.css'),encoding='utf-8').read()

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

# ---- 兵工阳光七采（第三平台，接口需登录态）----
nrd=os.path.join(DIST,'data','nr')
T('nr nav button with badge','data-plat="nr">兵工阳光七采<span class="badge-n" id="n-nr">' in html)
T('nr platform meta declared','nr: { name: "兵工阳光七采"' in app)
T('nr hash route enabled','h === "nr"' in app)
T('nr detail renderer wired','data/nr/detail/' in app and 'detailNr(d)' in app)
T('nr excluded from one-click selection','(plat === "zycg" || plat === "poly") && it.source !== "委托"' in app)
T('nr honest refresh cadence note','local_chrome_login' in app and '需本机已登录 Chrome 采集' in app)
T('record platform label maps nr','nr: "兵工七采"' in app and '"win" ? "喜报同步" : "保利"' not in app)
if os.path.isdir(nrd):
	nl=json.load(open(os.path.join(nrd,'list.json'),encoding='utf-8'))
	ns=json.load(open(os.path.join(nrd,'status.json'),encoding='utf-8'))
	ncat=json.load(open(os.path.join(nrd,'categories.json'),encoding='utf-8'))
	T('nr list exported',nl.get('total')==len(nl['items']) and len(nl['items'])>0,'total=%s'%nl.get('total'))
	T('nr items tagged platform nr',all(x.get('platform')=='nr' for x in nl['items']))
	T('nr status flags login采集',ns.get('fetch_mode')=='local_chrome_login')
	T('nr categories exported',isinstance(ncat.get('categories'),list))
	T('nr detail json exists per item',all(os.path.isfile(os.path.join(nrd,'detail','%s.json'%x['id'])) for x in nl['items']))
	fabricated=[]
	leaks=[]
	for x in nl['items']:
		dt=json.load(open(os.path.join(nrd,'detail','%s.json'%x['id']),encoding='utf-8'))
		# 只查联系人字段：雪花 id 里本来就含 11 位连续数字，全文正则只会误报
		for k in ('contact','contactMobile'):
			v=dt.get(k)
			if v and v!='[REDACTED]': leaks.append('%s:%s'%(x['id'],k))
		if bool(dt.get('tech_text'))!=bool(dt.get('has_tech')): fabricated.append(str(x['id']))
	T('nr no fabricated tech text',not fabricated,','.join(fabricated[:5]))
	T('nr details carry no mobile numbers',not leaks,','.join(leaks[:5]))
coll=open(os.path.join(ROOT,'nr_collect.js'),encoding='utf-8').read()
T('collector redacts contact fields','contactMobile: 1' in coll and '[REDACTED]' in coll)
T('collector stops on first failure','failed = true' in coll and 'out.stopped_reason' in coll)
T('collector caps call count','maxCalls' in coll and '达到 maxCalls' in coll)

if not all(x[1] for x in checks):raise SystemExit(1)
print('%d/%d PASSED'%(len(checks),len(checks)))
