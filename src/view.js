'use strict'
const {numberMessages,branchRanges}=require('./export')
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN',{maximumFractionDigits:8}) : '未知'
const shortId=(branch,id)=>branch.labels?.get(id)||id.slice(0,8)
function pathInfo(b) {
  if(!b.path || b.path.length<2) return ''
  const depth=b.complete?'分叉深度 '+b.depth:'已核实 '+(b.path.length-1)+' 级 · 根会话待确认'
  const nodes=b.path.map((node,i)=>{
    const description=node.id===b.id?'当前':i===0?(b.complete?'根会话':'最早可核实'):''
    const link=i?'<span>从上一级第 '+node.point+' 轮后分出</span>':''
    return '<li>'+link+'<div>'+esc(node.title||'未命名会话')+' <code>'+esc(shortId(b,node.id))+
      '</code>'+(description?' <b>'+description+'</b>':'')+'</div></li>'
  }).join('')
  return '<details class="lineage" open><summary>继承路径 · '+depth+'</summary><ol>'+nodes+'</ol></details>'
}

function originLabel(branch,turn) {
  if(!branch || branch.kind==='root') return ''
  const id=branch.origins?.[turn-1]
  if(!id) return ' · 来源待确认'
  if(id===branch.id) return branch.verified?' · 本分支新增':' · 本分支新增（按标记）'
  const node=branch.path.find(n=>n.id===id)
  return ' · 继承自 '+esc(node?.title?.slice(0,18)||'会话')+' · '+esc(shortId(branch,id))
}

function branchInfo(b) {
  if(!b) return ''
  const short=id=>esc(shortId(b,id))
  const current=b.id?' · '+short(b.id):''
  if(b.kind==='root') return '<div class="origin" title="'+esc(b.id||'').replaceAll('"','&quot;')+'">原会话（未发现分叉标记）'+current+' · 共 '+b.added+' 轮</div>'
  const label=b.kind==='unknown'?'来源待确认':b.verified?'Fork 分支 · 已核实直接来源':'Fork 分支 · 仅本地标记'
  const parent=b.parentId?'<div>直接父会话　'+esc(b.parentTitle||'未命名或不可用')+' · '+short(b.parentId)+'</div>':''
  const counts=b.kind==='fork'?'<section><div>父会话分叉点<strong>'+(b.verified?'第 '+b.point+' 轮后':'待核实')+
    '</strong></div><div>继承历史<strong>'+b.inherited+' 轮</strong></div><div>本支新增<strong>'+b.added+' 轮</strong></div></section>':''
  const ids=b.parentId?'<details><summary>查看会话标识</summary>当前会话　'+esc(b.id)+'<br>直接父会话　'+esc(b.parentId)+
    (b.requestId?'<br>边界请求　'+esc(b.requestId):'')+'</details>':''
  return '<div class="fork"><b>'+label+current+'</b>'+parent+counts+
    (b.reason?'<aside>'+esc(b.reason)+'</aside>':'')+pathInfo(b)+ids+
    (b.verified && !b.cycle?'':'<div class="hint">分叉位置未核实，仅显示整段会话的用量。</div>')+'</div>'
}
function usageTable({added,inherited,total,issues}) {
  const groups=[added,inherited,total]
  const rows=[['总 Token','total_tokens'],['积分','credit'],['缓存命中率','rate'],
    ['输入','prompt_tokens'],['输出','completion_tokens'],['思考','completion_thinking_tokens'],
    ['缓存命中','prompt_cache_hit_tokens'],['未命中','prompt_cache_miss_tokens'],['写入','prompt_cache_write_tokens']]
  function value(group,key) {
    const u=group.usage
    if(!group.count && group.pending) return '待记录'
    if(key!=='rate') return fmt(u[key])
    if(u.prompt_tokens===0) return '—'
    return u.prompt_tokens>0 && Number.isFinite(u.prompt_cache_hit_tokens)
      ? (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%' : '未知'
  }
  const headline=Number.isFinite(added.usage.total_tokens)?fmt(added.usage.total_tokens)+' Token':value(added,'total_tokens')
  const status=issues.length?'（待核实）':total.pending?'（记录不全）':''
  const body=rows.map(([label,key])=>'<tr><th scope="row">'+label+'</th>'+
    groups.map(group=>'<td>'+value(group,key)+'</td>').join('')+'</tr>').join('')
  return '<details class="usage"><summary>用量明细　·　本支新增 '+headline+status+'</summary>'+
    (issues.length?'<aside>'+esc(issues.join('、'))+'。仅汇总可确认的调用，可能与用量文件不同。</aside>':'')+
    (total.pending?'<aside>部分请求仍待记录，当前仅汇总已收到的用量。请稍后刷新。</aside>':'')+
    '<div class="usageScroll"><table><thead><tr><th scope="col">统计项目</th><th scope="col">本支新增</th>'+
    '<th scope="col">继承消耗</th><th scope="col">路径累计</th></tr></thead><tbody>'+body+'</tbody></table></div>'+
    '<div class="hint">本支新增 '+added.count+' 次调用，继承 '+inherited.count+' 次。路径累计包含继承消耗，请勿与父会话相加。</div></details>'
}

function render(log, title, nonce, rows=numberMessages(log.messages), revision=1, available=false, navigation={}) {
  const total=rows.at(-1)?.turn||0
  const position=navigation.position
  const navigationButtons=nonce && available?
    (navigation.back?'<button id="back">← 返回</button>':'')+'<button id="showRelations">关联会话</button>':''
  const u = log.usage
  const rate = u.prompt_tokens>0 && u.prompt_cache_hit_tokens!=null
    ? (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%' : '未知'
  const metrics = [['总 Token',fmt(u.total_tokens)],['积分',fmt(u.credit)],['缓存命中率',rate],
    ['输入',fmt(u.prompt_tokens)],['输出',fmt(u.completion_tokens)],['思考',fmt(u.completion_thinking_tokens)],
    ['缓存命中',fmt(u.prompt_cache_hit_tokens)],['未命中',fmt(u.prompt_cache_miss_tokens)],['写入',fmt(u.prompt_cache_write_tokens)]]
  const actions = nonce ? '<button id="pick">切换会话</button><button id="refresh">刷新</button><button id="copy">复制全文</button><button id="save">导出 Markdown</button><button id="users" title="复制全部用户发言，保留原轮号">提取用户发言</button><button id="custom">自定义导出</button>' : '<b>示例预览</b>'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${nonce?"'nonce-"+nonce+"'":"'none'"}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>会话拾记</title><style>
*{box-sizing:border-box}body{margin:0;background:var(--vscode-editor-background,#f8f9f7);color:var(--vscode-editor-foreground,#202f35);font:15px/1.8 var(--vscode-font-family,'Microsoft YaHei',sans-serif)}
main,nav{max-width:860px;margin:auto;padding:0 5%}header{position:sticky;top:0;z-index:1;background:inherit;border-bottom:1px solid #89979c44}
nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-block:14px}strong{margin-right:auto;font-size:17px}
button{font:inherit;font-size:13px;background:transparent;color:inherit;border:1px solid #89979c77;border-radius:6px;padding:4px 10px;cursor:pointer}
button:hover{background:#89979c26}#custom,#copySelection{background:var(--vscode-button-background,#11695f);color:var(--vscode-button-foreground,white);border-color:transparent}
#custom:hover,#copySelection:hover{background:var(--vscode-button-hoverBackground,#08564d)}
button:disabled,input:disabled{opacity:.5;cursor:default}
dialog{width:min(490px,94vw);padding:22px;border-radius:12px;border:1px solid #89979c66;background:var(--vscode-editor-background,#fff);color:inherit;max-height:92vh;overflow:auto}
dialog::backdrop{background:#10182066}
.dialogTop,.exports,fieldset div{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
#closeExport{font-size:21px;line-height:1.2;border:0}
fieldset{margin:16px 0;padding:0;border:0;min-width:0}legend{font-size:13px;font-weight:bold;color:var(--vscode-descriptionForeground);margin-bottom:5px}
fieldset div{margin:5px 0;min-height:32px}
dialog label{background:none;font-size:14px;font-weight:400;cursor:pointer;padding:2px 0}
.roles label{margin-right:15px}
input{accent-color:var(--vscode-button-background,#11695f);vertical-align:middle;margin:0 6px 0 0}
input[type=number]{width:84px;max-width:25vw;padding:5px;border:1px solid #89979c77;border-radius:5px;background:var(--vscode-input-background,#eee);color:inherit;margin:0}
.reading{padding:12px 16px;border-radius:8px;background:#20b69915;font-size:14px}
#notice{font-size:13px}.hint{font-size:12px;color:var(--vscode-descriptionForeground);margin:8px 0 17px}
.exports{justify-content:flex-end}article small{float:right;font-size:12px;max-width:80%;overflow-wrap:anywhere}article p{clear:both}
main{padding-block:34px 90px}small,b{color:var(--vscode-textLink-foreground,#11695f);letter-spacing:1px}
h1{font-size:24px;line-height:1.5;margin:6px 0 20px;overflow-wrap:anywhere}
details{border:1px solid #89979c55;border-radius:10px;padding:12px 18px;font-size:14px}summary{cursor:pointer}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin-top:14px}
section div{padding:10px;background:#89979c10;border-radius:6px}section strong{display:block}
article{padding:24px 0;border-bottom:1px solid #89979c44}
label{font-size:13px;font-weight:600;display:inline-block;padding:1px 10px;border-radius:6px;background:#20b69922}
.user label{background:#8383ff26}p{white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0 0}
aside{padding:10px;border-left:3px solid #dd9532;margin:12px 0}
.origin,.fork{margin:0 0 16px;overflow-wrap:anywhere;font-size:14px}
.origin{color:var(--vscode-descriptionForeground)}
.fork{padding:14px 18px;background:#20b6990b;border-left:3px solid var(--vscode-textLink-foreground,#11695f);border-radius:6px}
.fork section{grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:6px}
.fork details{margin-top:10px;border:0;padding:0;font-size:13px}
.fork .hint{margin:8px 0 0}
.lineage ol{list-style:none;padding:0 0 0 6px;margin:12px 0;max-height:290px;overflow:auto}
.lineage li{position:relative;border-left:1px solid #89979c66;padding:0 0 6px 18px}
.lineage li div:before{content:"";position:absolute;left:-5px;margin-top:7px;width:9px;height:9px;border-radius:50%;background:var(--vscode-textLink-foreground,#11695f)}
.lineage li span,.lineage code{font-size:12px;color:var(--vscode-descriptionForeground,#58646a)}
.lineage li:last-child div{font-weight:bold}
.lineage b{margin-left:6px;font-size:12px}
#relations{overflow-wrap:anywhere}
#relations li button{color:var(--vscode-textLink-foreground,#11695f);text-align:left;white-space:normal;overflow-wrap:anywhere;max-width:100%}
#back{font-weight:600}
article.arrival{background:#20b69910;box-shadow:inset 3px 0 var(--vscode-textLink-foreground,#11695f);padding-left:12px}
.arrival .hint{display:block;font-weight:600;color:var(--vscode-textLink-foreground,#11695f)}
#relations summary span,#relations small{color:var(--vscode-descriptionForeground,#58646a);font-size:12px}
#relations ul{list-style:none;padding:0;margin:4px 0 12px}
#relations li{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;padding:5px 0;border-bottom:1px solid #89979c33}
#relations code{font-size:12px;margin-right:auto}
.usageScroll{overflow-x:auto;margin:12px 0}
.usage table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;white-space:nowrap}
.usage td,.usage th{text-align:right;padding:6px 10px;border-bottom:1px solid #89979c40}
.usage th:first-child{text-align:left;padding-left:0}
.usage tbody th{font-weight:400}
.usage tr>:nth-child(2){background:#20b69912;color:var(--vscode-textLink-foreground,#11695f);font-weight:600}
.usage tbody tr:nth-child(3)>*{border-bottom:2px solid #89979c66}
</style></head><body><header><nav><strong>会话拾记</strong>${navigationButtons}${actions}</nav></header>
<main><small>CODEBUDDY　/　${total} 轮　·　${log.messages.length} 条消息</small><h1>${esc(title)}</h1>
${branchInfo(log.branch)}
${nonce && available?'<details id="relations"><summary>关联会话　<span>展开查询本项目</span></summary><div id="relatedList" aria-live="polite"></div></details>':''}
${log.branchUsage?usageTable(log.branchUsage):`<details><summary>用量明细　·　${fmt(u.total_tokens)} Token　·　${fmt(u.credit)} 积分${log.partial?'（记录不全）':''}</summary>
<section>${metrics.map(([label,value])=>'<div>'+label+'<strong>'+value+'</strong></div>').join('')}</section>
仅汇总已记录的 ${log.count} 次调用，用量不写入正文。</details>`}
${log.warnings.map(w=>'<aside>'+esc(w)+'</aside>').join('')}
${rows.map(({turn,first,message:m})=>{
  const arrival=navigation.marked && first && turn===position?.turn
  const anchor=first?' id="turn-'+turn+'" data-turn="'+turn+'" tabindex="-1"':''
  const note=arrival?'<span class="hint">'+(position.empty?'本分支暂无新增对话，已定位到最后继承轮':'已定位到第 '+turn+' 轮')+'</span>':''
  return '<article'+anchor+' class="'+m.role+(arrival?' arrival':'')+'">'+note+'<small>第 '+turn+' 轮'+
    (first?originLabel(log.branch,turn):'')+'</small><label>'+(m.role==='user'?'用户':'AI')+'</label><p>'+esc(m.body)+'</p></article>'
}).join('')}
</main>${nonce?chooser(total,log.branch)+`<script nonce="${nonce}">(${exportControls.toString()})(${revision},${JSON.stringify(position||null)})</script>`:''}</body></html>`
}
module.exports = render

// Webview actions are bound to the displayed snapshot.
function exportControls(revision,restore) {
  const api=acquireVsCodeApi()
  const el=id=>document.getElementById(id)
  const dialog=el('exportDialog')
  const form=el('selection')
  let seq=0,timer
  const options=()=>({
    mode:form.elements.mode.value,role:form.elements.role.value,
    count:el('count').valueAsNumber,from:el('from').valueAsNumber,to:el('to').valueAsNumber
  })
  function send(type) {
    api.postMessage({type,revision,seq,options:options()})
  }
  function block(value) {
    el('copySelection').disabled=value
    el('saveSelection').disabled=value
  }
  function update() {
    seq++
    clearTimeout(timer)
    const mode=options().mode
    el('count').disabled=mode!=='last'
    el('from').disabled=el('to').disabled=mode!=='range'
    block(true)
    el('summary').textContent='正在估算…'
    el('estimate').textContent=''
    el('notice').textContent=''
    timer=setTimeout(()=>send('estimate'),100)
  }
  const relations=el('relations'),list=el('relatedList')
  let requested=false,departure
  const headerBottom=()=>document.querySelector('header').getBoundingClientRect().bottom+8
  function location() {
    const top=headerBottom()
    const turns=document.querySelectorAll('[data-turn]')
    let low=0,high=turns.length
    while(low<high) {
      const mid=(low+high)>>1
      if(turns[mid].getBoundingClientRect().top<=top) low=mid+1
      else high=mid
    }
    const article=turns[low-1]
    return {turn:article?Number(article.dataset.turn):0,
      offset:article?top-article.getBoundingClientRect().top:window.scrollY,expanded:!!relations?.open}
  }
  function move(node,offset=0) {
    node.focus({preventScroll:true})
    window.scrollBy(0,node.getBoundingClientRect().top-headerBottom()+offset)
  }
  function resume() {
    if(!restore) return
    const position=restore
    restore=null
    requestAnimationFrame(()=>{
      const article=el('turn-'+position.turn)
      if(article) move(article,position.offset)
      else window.scrollTo(0,position.offset)
    })
  }
  if(el('back')) el('back').onclick=()=>api.postMessage({type:'back',revision})
  if(relations) el('showRelations').onclick=()=>{
    if(!departure) departure=location()
    relations.open=true
    move(relations.querySelector('summary'))
  }
  if(relations) relations.ontoggle=()=>{
    if(!relations.open) {departure=null;return}
    if(requested) return
    requested=true
    list.textContent='正在核对本项目的分叉记录…'
    api.postMessage({type:'related',revision})
  }
  function showRelated(r) {
    list.textContent=r.error || ''
    if(r.error) {requested=false;resume();return}
    const data=r.data
    function add(parent,tag,text='') {
      const node=document.createElement(tag)
      node.textContent=text
      parent.appendChild(node)
      return node
    }
    function group(name,items,source) {
      if(!items.length) return
      add(list,'b',name+' · '+items.length)
      const ul=add(list,'ul')
      for(const item of items) {
        const li=add(ul,'li')
        const button=add(li,'button',item.title||'未命名会话')
        button.title='跳转到 '+item.id
        button.onclick=()=>api.postMessage({type:'jump',revision,id:item.id,position:departure||location()})
        add(li,'code',item.short||item.id.slice(0,8)).title=item.id
        const count=item.total!=null?'共 '+item.total+' 轮':item.added?'新增 '+item.added+' 轮':'暂无新增'
        const time=item.time?' · '+new Date(item.time).toLocaleString('zh-CN'):''
        add(li,'small',source+'第 '+item.point+' 轮后分出 · '+count+time)
      }
    }
    if(data.parent) group('直接父会话',[data.parent],'当前会话从父会话')
    group('直接子会话',data.children,'从当前会话')
    group('同点兄弟会话',data.same,'从父会话')
    group('不同点兄弟会话',data.different,'从父会话')
    if(!list.childElementCount) add(list,'div','未找到可核实的关联会话。')
    if(data.unverified) add(list,'div','直接来源待确认，暂不判断兄弟关系。')
    if(data.skipped) add(list,'div','有 '+data.skipped+' 份记录无法核实，结果可能不完整。')
    add(list,'small','点击标题跳转，使用顶部「返回」回到上次位置。新分支请刷新后查看。')
    resume()
  }
  window.addEventListener('message',event=>{
    if(relations && event.data?.type==='related' && event.data.revision===revision)
      return showRelated(event.data)
    const r=event.data
    if(r?.revision!==revision || r.seq!==seq || !dialog.open) return
    if(r.error) {el('summary').textContent=r.error;return}
    const s=r.summary
    if(!s) return
    const fmt=n=>n.toLocaleString('zh-CN')
    el('summary').textContent='范围 '+s.start+'–'+s.end+' 轮　·　导出 '+fmt(s.turns)+' 轮 / '+fmt(s.messages)+' 条消息'
    el('estimate').textContent=fmt(s.characters)+' 字符　·　约 '+fmt(s.tokens)+' Token'
    el('notice').textContent=s.notices.join(' ')
    block(false)
  })
  if(restore?.expanded && relations) relations.open=true
  else resume()
  for(const id of ['pick','refresh','copy','save'])
    el(id).onclick=()=>api.postMessage({type:id,revision,position:id==='refresh'?location():undefined})
  el('users').onclick=()=>send('users')
  el('custom').onclick=()=>{dialog.showModal();update()}
  el('closeExport').onclick=()=>dialog.close()
  dialog.onclose=()=>{seq++;clearTimeout(timer)}
  form.oninput=update
  form.onsubmit=e=>e.preventDefault()
  for(const id of ['copySelection','saveSelection']) {
    el(id).onclick=()=>{if(!el(id).disabled) send(id)}
  }
}

function branchOptions(branch,total) {
  const ranges=branchRanges(branch,total)
  if(!ranges) return ''
  if(ranges.error) return '<p class="hint">'+esc(ranges.error)+'</p>'
  return ['inherited','added'].map(mode=>{
    const {label,start,end,error}=ranges[mode]
    const note=error || (start===end?'第 '+start+' 轮':'第 '+start+'–'+end+' 轮')
    return '<div><label><input name="mode" type="radio" value="'+mode+'"'+(error?' disabled':'')+'>'+
      label+'</label><small>'+esc(note)+'</small></div>'
  }).join('')
}

function chooser(total,branch) {
  return `<dialog id="exportDialog" aria-labelledby="selectionTitle">
  <div class="dialogTop"><strong id="selectionTitle">自定义导出</strong><small>共 ${total} 轮</small>
    <button id="closeExport" aria-label="关闭导出窗口">×</button></div>
  <form id="selection">
    <fieldset><legend>导出范围</legend>
      <div><label><input name="mode" type="radio" value="all" checked>全部对话</label></div>
      ${branchOptions(branch,total)}
      <div><label><input name="mode" type="radio" value="last">最近</label>
        <input id="count" type="number" min="1" value="${Math.min(total,50)}" aria-label="最近轮数" disabled>轮</div>
      <div><label><input name="mode" type="radio" value="range">指定</label>
        <input id="from" type="number" min="1" max="${total}" value="1" aria-label="起始轮" disabled>至
        <input id="to" type="number" min="1" max="${total}" value="${total}" aria-label="结束轮" disabled>轮</div>
    </fieldset>
    <fieldset class="roles"><legend>导出内容</legend>
      <label><input name="role" type="radio" value="both" checked>用户与 AI</label>
      <label><input name="role" type="radio" value="user">仅用户</label>
      <label><input name="role" type="radio" value="assistant">仅 AI</label>
    </fieldset>
  </form>
  <div class="reading" aria-live="polite"><div id="summary"></div><strong id="estimate"></strong>
    <div id="notice"></div></div>
  <p class="hint">按导出的 Markdown 文本粗估，含标题与换行。不同模型的分词方式不同，请预留空间。</p>
  <div class="exports"><button id="saveSelection" disabled>另存 Markdown</button>
    <button id="copySelection" disabled>复制选段</button></div>
  </dialog>`
}
