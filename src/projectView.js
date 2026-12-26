'use strict'
const path=require('node:path')
const crypto=require('node:crypto')
const {scanProject}=require('./projectUsage')
const fmt=v=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:8}):'未知'
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')

function render(root,r) {
  const nonce=crypto.randomBytes(18).toString('hex')
  const u=r.usage
  const rate=u.prompt_tokens===0?'—':u.prompt_tokens>0 && Number.isFinite(u.prompt_cache_hit_tokens)?
    (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%':'未知'
  const warnings=[]
  const reasons={ownership:'项目归属不符或不明',invalid:'记录损坏',changing:'读取时发生变化',unsafe:'非常规文件',unreadable:'无法读取'}
  for(const [k,n] of Object.entries(r.skips)) if(n) warnings.push(reasons[k]+'，跳过 '+fmt(n)+' 份文件')
  if(r.missingParents) warnings.push(fmt(r.missingParents)+' 个父会话未找到，已保留可识别的继承调用')
  if(r.incomplete) warnings.push(fmt(r.incomplete)+' 份文件存在未匹配的提问或没有用量记录')
  if(r.missing) warnings.push(fmt(r.missing)+' 条记录缺少调用标识，未计入')
  if(r.conflicts) warnings.push(fmt(r.conflicts)+' 组相同标识的用量不一致，共排除 '+fmt(r.excluded)+' 条记录')
  if(!r.unique) warnings.push('没有可确认的调用，无法确定消耗')
  else if(Object.values(u).some(v=>v==null)) warnings.push('部分用量字段缺失，相关指标显示为未知')
  const card=(title,value)=>'<div><span>'+title+'</span><strong>'+value+'</strong></div>'
  const list=(title,rows)=>'<section><h2>'+title+'</h2><dl>'+rows.map(([label,n])=>
    '<div><dt>'+label+'</dt><dd>'+fmt(n)+'</dd></div>').join('')+'</dl></section>'
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\';script-src \'nonce-'+nonce+'\'">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>项目用量</title><style>'+
    'body{font:14px/1.6 var(--vscode-font-family,sans-serif);color:var(--vscode-editor-foreground);font-variant-numeric:tabular-nums}'+
    'main{max-width:920px;margin:auto;padding:32px 3%}header,dl div{display:flex;align-items:center;justify-content:space-between;gap:10px}'+
    'h1{font-size:22px;margin:0;overflow-wrap:anywhere}h2{font-size:16px;margin:0 0 10px}small,span,footer{color:var(--vscode-descriptionForeground)}'+
    'button{cursor:pointer;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;border-radius:5px;padding:7px 16px;white-space:nowrap}'+
    'button:hover{background:var(--vscode-button-hoverBackground)}.cards,.tables{display:grid;gap:14px;margin:22px 0;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr))}'+
    '.tables{grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}.cards div,section{border:1px solid #89979c55;border-radius:10px;padding:16px}'+
    '.cards div:first-child{background:#20b69912;border-color:#20b69977}strong{display:block;font-size:23px;overflow-wrap:anywhere}'+
    'dl{margin:0}dl div{padding:7px 0;border-top:1px solid #89979c33}dd{margin:0;font-weight:600}aside{padding:10px 16px;border-left:3px solid #dd9532}ul{margin:4px 0}'+
    '</style></head><body><main><header><h1>项目用量 · '+esc(path.basename(root)||root)+'</h1><button id="refresh">刷新</button></header>'+
    '<small>本地记录 · '+esc(new Date(r.time).toLocaleString('zh-CN'))+' · 已读取 '+fmt(r.accepted)+' / '+fmt(r.files)+' 个文件，空文件 '+fmt(r.empty)+' 个</small>'+
    '<div class="cards">'+card('去重后 Token',fmt(u.total_tokens))+card('消耗积分',fmt(u.credit))+card('缓存命中率',rate)+'</div>'+
    (warnings.length?'<aside><b>统计不完整 · 仅显示可确认的用量</b><ul>'+warnings.map(w=>'<li>'+esc(w)+'</li>').join('')+'</ul></aside>':'')+
    '<div class="tables">'+list('Token 明细',[['输入',u.prompt_tokens],['输出',u.completion_tokens],['思考',u.completion_thinking_tokens],
      ['缓存命中',u.prompt_cache_hit_tokens],['缓存未命中',u.prompt_cache_miss_tokens],['缓存写入',u.prompt_cache_write_tokens]])+
    list('去重明细',[['原始用量记录',r.raw],['唯一调用',r.unique],['排除重复记录',r.duplicates],['排除重复 Token',r.duplicateTokens],
      ['缺少标识的记录',r.missing],['冲突记录',r.excluded]])+'</div>'+
    '<footer>同一调用在多个分支中仅计一次。命中率按总命中量除以总输入量计算。仅统计所选项目本机可见的记录，实际扣费请以官方账单为准。</footer>'+
    '</main><script nonce="'+nonce+'">const api=acquireVsCodeApi();document.getElementById("refresh").onclick=()=>api.postMessage("refresh")</script></body></html>'
}

async function openProject(vscode,library) {
  const ui=vscode.window,ws=vscode.workspace
  const folders=()=> (ws.workspaceFolders||[]).filter(f=>f.uri.scheme==='file')
  const options=folders().map(f=>({label:f.name||path.basename(f.uri.fsPath),description:f.uri.fsPath}))
  if(!ws.isTrusted || !options.length) return ui.showWarningMessage('请先打开受信任的本地项目。')
  const choice=options.length===1?options[0]:await ui.showQuickPick(options,{title:'会话拾记 · 选择要统计的项目'})
  if(!choice) return
  const root=choice.description
  let panel,busy=false,disposed=false
  async function refresh() {
    if(busy || disposed) return
    busy=true
    try {
      const available=()=>ws.isTrusted && folders().some(f=>f.uri.fsPath===root)
      if(!available()) throw Error('项目已切换，请重新打开项目用量。')
      const result=await ui.withProgress({location:vscode.ProgressLocation.Notification,
        title:'会话拾记 · 正在统计 '+choice.label,cancellable:true},async(progress,token)=>{
        let done=0
        const cancelled=()=>disposed || token.isCancellationRequested || !available()
        const r=await scanProject({root,library,cancelled,progress:n=>progress.report({increment:100/n,message:++done+' / '+n})})
        if(!cancelled()) return r
      })
      if(!result || disposed || !available()) return
      if(!panel) {
        panel=ui.createWebviewPanel('journal.projectUsage','项目用量 · '+choice.label,
          vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]})
        panel.onDidDispose(()=>{disposed=true})
        panel.webview.onDidReceiveMessage(action=>{if(action==='refresh') return refresh()})
      }
      panel.webview.html=render(root,result)
    } catch(e) {
      if(!disposed) ui.showErrorMessage('会话拾记 · '+e.message+(panel?' 仍显示上次结果。':''))
    } finally {busy=false}
  }
  await refresh()
}

module.exports={openProject,render}
