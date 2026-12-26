'use strict'
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN',{maximumFractionDigits:8}) : '未知'
function render(log, title, nonce, rows=require('./export').numberMessages(log.messages), revision=1) {
  const total=rows.at(-1)?.turn||0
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
main,nav{max-width:860px;margin:auto;padding:0 5%}header{position:sticky;top:0;background:inherit;border-bottom:1px solid #89979c44}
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
.exports{justify-content:flex-end}article small{float:right;font-size:12px}
main{padding-block:34px 90px}small,b{color:var(--vscode-textLink-foreground,#11695f);letter-spacing:1px}
h1{font-size:24px;line-height:1.5;margin:6px 0 20px;overflow-wrap:anywhere}
details{border:1px solid #89979c55;border-radius:10px;padding:12px 18px;font-size:14px}summary{cursor:pointer}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin-top:14px}
section div{padding:10px;background:#89979c10;border-radius:6px}section strong{display:block}
article{padding:24px 0;border-bottom:1px solid #89979c44}
label{font-size:13px;font-weight:600;display:inline-block;padding:1px 10px;border-radius:6px;background:#20b69922}
.user label{background:#8383ff26}p{white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0 0}
aside{padding:10px;border-left:3px solid #dd9532;margin:12px 0}
</style></head><body><header><nav><strong>会话拾记</strong>${actions}</nav></header>
<main><small>CODEBUDDY　/　${total} 轮　·　${log.messages.length} 条消息</small><h1>${esc(title)}</h1>
<details><summary>用量明细　·　${fmt(u.total_tokens)} Token　·　${fmt(u.credit)} 积分${log.partial?'（记录不全）':''}</summary>
<section>${metrics.map(([label,value])=>'<div>'+label+'<strong>'+value+'</strong></div>').join('')}</section>
仅汇总已记录的 ${log.count} 次调用，用量不写入正文。</details>
${log.warnings.map(w=>'<aside>'+esc(w)+'</aside>').join('')}
${rows.map(({turn,message:m})=>'<article class="'+m.role+'"><small>第 '+turn+' 轮</small><label>'+(m.role==='user'?'用户':'AI')+'</label><p>'+esc(m.body)+'</p></article>').join('')}
</main>${nonce?chooser(total)+`<script nonce="${nonce}">(${exportControls.toString()})(${revision})</script>`:''}</body></html>`
}
module.exports = render

// Runs inside the Webview. Only options cross to the extension host.
function exportControls(revision) {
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
  window.addEventListener('message',event=>{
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
  for(const id of ['pick','refresh','copy','save']) el(id).onclick=()=>api.postMessage(id)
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

function chooser(total) {
  return `<dialog id="exportDialog" aria-labelledby="selectionTitle">
  <div class="dialogTop"><strong id="selectionTitle">自定义导出</strong><small>共 ${total} 轮</small>
    <button id="closeExport" aria-label="关闭导出窗口">×</button></div>
  <form id="selection">
    <fieldset><legend>导出范围</legend>
      <div><label><input name="mode" type="radio" value="all" checked>全部对话</label></div>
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
