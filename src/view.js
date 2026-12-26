'use strict'
const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN',{maximumFractionDigits:8}) : '未知'
function render(log, title, nonce) {
  const u = log.usage
  const rate = u.prompt_tokens>0 && u.prompt_cache_hit_tokens!=null
    ? (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%' : '未知'
  const metrics = [['总 Token',fmt(u.total_tokens)],['积分',fmt(u.credit)],['缓存命中率',rate],
    ['输入',fmt(u.prompt_tokens)],['输出',fmt(u.completion_tokens)],['思考',fmt(u.completion_thinking_tokens)],
    ['缓存命中',fmt(u.prompt_cache_hit_tokens)],['未命中',fmt(u.prompt_cache_miss_tokens)],['写入',fmt(u.prompt_cache_write_tokens)]]
  const actions = nonce ? '<button id="pick">切换会话</button><button id="refresh">刷新</button><button id="copy">复制全文</button><button id="save">导出 Markdown</button>' : '<b>示例预览</b>'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${nonce?"'nonce-"+nonce+"'":"'none'"}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>会话拾记</title><style>
*{box-sizing:border-box}body{margin:0;background:var(--vscode-editor-background,#f8f9f7);color:var(--vscode-editor-foreground,#202f35);font:15px/1.8 var(--vscode-font-family,'Microsoft YaHei',sans-serif)}
main,nav{max-width:860px;margin:auto;padding:0 5%}header{position:sticky;top:0;background:inherit;border-bottom:1px solid #89979c44}
nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-block:14px}strong{margin-right:auto;font-size:17px}
button{font:inherit;font-size:13px;background:transparent;color:inherit;border:1px solid #89979c77;border-radius:6px;padding:4px 10px;cursor:pointer}
button:hover{background:#89979c26}#save{background:#11695f;color:white}#save:hover{background:#08564d}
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
<main><small>CODEBUDDY　/　${log.messages.length} 条消息</small><h1>${esc(title)}</h1>
<details><summary>用量明细　·　${fmt(u.total_tokens)} Token　·　${fmt(u.credit)} 积分${log.partial?'（记录不全）':''}</summary>
<section>${metrics.map(([label,value])=>'<div>'+label+'<strong>'+value+'</strong></div>').join('')}</section>
仅汇总已记录的 ${log.count} 次调用，用量不写入正文。</details>
${log.warnings.map(w=>'<aside>'+esc(w)+'</aside>').join('')}
${log.messages.map(m=>'<article class="'+m.role+'"><label>'+(m.role==='user'?'用户':'AI')+'</label><p>'+esc(m.body)+'</p></article>').join('')}
</main>${nonce?`<script nonce="${nonce}">const api=acquireVsCodeApi();document.querySelectorAll('button').forEach(b=>b.onclick=()=>api.postMessage(b.id))</script>`:''}</body></html>`
}
module.exports = render
