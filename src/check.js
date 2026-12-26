'use strict'
const path=require('node:path')
const fs=require('node:fs/promises')
const {read}=require('./journal')
const {store,identity}=require('./state')
const {staleName,readForSync,documents,forkLayout,titleOf,sessionKey,projectName,fold}=require('./auto')

const uncertain=reason=>({status:'无法确认',reason})
const normalize=text=>text.replace(/\r\n?/g,'\n')
const same=(a,b)=>fold(path.resolve(a))===fold(path.resolve(b))
async function signature(file) {
  const s=await fs.lstat(file)
  if (!s.isFile()) throw Error('需要常规文件。')
  return [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
}

// Compare the renderer's output, never interpret headings inside user code.
function compare(expected,actual) {
  const left=normalize(expected).split('\n'),right=normalize(actual).split('\n')
  const titleChanged=left[0]!==right[0]
  let i=1
  while(i<left.length && i<right.length && left[i]===right[i]) i++
  const bodyChanged=i<left.length || i<right.length
  const differences=[]
  for(const row of [titleChanged?0:null,bodyChanged?i:null]) {
    if(row===null) continue
    const a=left[row],b=right[row]
    let col=0
    while(a!=null && b!=null && col<a.length && a[col]===b[col]) col++
    function snippet(line) {
      if(line===undefined) return '〔文件结束〕'
      if(!line) return '〔空行〕'
      const start=Math.max(0,col-65),end=col+145
      return (start?'…':'')+line.slice(start,end)+(end<line.length?'…':'')
    }
    differences.push({line:row+1,column:col+1,expected:snippet(a),actual:snippet(b)})
  }
  return {status:differences.length?'有差异':'一致',titleChanged,bodyChanged,differences}
}

async function locate(root,library,name) {
  const dir=path.join(root,'会话日志','.state')
  const state=await store(root)
  if (!await identity(dir)) return
  const records=[]
  for(const entry of await fs.readdir(dir,{withFileTypes:true})) {
    if(!/^[a-f0-9]{64}\.json$/.test(entry.name)) continue
    const key=entry.name.slice(0,-5)
    const local=path.join(dir,entry.name)
    const before=await signature(local)
    const data=await state.get(key)
    if(data && fold(data.name)===fold(name)) records.push({data,key,local,before})
  }
  if(records.length!==1) return
  const record=records[0]
  const folders=(await fs.readdir(library,{withFileTypes:true})).filter(d=>d.isDirectory() && fold(d.name)===projectName(root))
  if(folders.length!==1) return
  const folder=path.join(library,folders[0].name)
  const sources=(await fs.readdir(folder,{withFileTypes:true})).filter(f=>
    f.isFile() && f.name.endsWith('.jsonl') && sessionKey(root,f.name)===record.key)
  if(sources.length!==1) return
  return {...record,source:path.join(folder,sources[0].name)}
}

async function inspect({root,file,library,dirty=()=>false}) {
  try {
    const base=path.join(root,'会话日志'),folder=path.join(base,'日志')
    if(!same(path.dirname(file),folder) || path.extname(file)!=='.md')
      return uncertain('请选择当前项目「会话日志 → 日志」下自动生成的 Markdown。')
    if(dirty()) return uncertain('编辑器中有未保存的修改。请先另存批注或处理修改，再检查磁盘文件。')
    if(!await identity(base) || !await identity(folder)) return uncertain('找不到日志目录。')
    const mdStamp=await signature(file)
    const match=await locate(root,library,path.basename(file,'.md'))
    if(!match) return uncertain('无法唯一匹配会话。请确认日志未被手动改名，且项目的 .state 和原始会话仍在。')
    const {data,local,before,source}=match
    if(data.pending) return uncertain('上一次写入尚未确认完成。请稍后重试，保留原文件。')
    const sourceStamp=await signature(source)
    const [log,actual]=await Promise.all([data.usageFormat===2?readForSync(source):read(source),fs.readFile(file,'utf8')])
    if(dirty() || mdStamp!==await signature(file) || sourceStamp!==await signature(source) ||
       before!==await signature(local)) return uncertain('检查期间文件发生变化，请等写入完成后重试。')
    if(log.cwd && !same(log.cwd,root)) return uncertain('源记录所属项目与当前项目不同。')
    if(log.invalid || log.unknown) return uncertain('源记录包含无法解析的行或未知消息角色。请先核对原始会话。')
    const turns=log.messages.filter(m=>m.role==='user').length
    if(!turns || log.messages.at(-1)?.role!=='assistant')
      return uncertain('没有可核对的已完成对话，或 AI 仍在回复。请等待本轮结束。')
    if(turns<data.cursor?.turns || Number(sourceStamp.split(':')[2])<data.cursor?.offset)
      return uncertain('原始记录比上次保存时更短，可能已被截断。请保留现有日志。')
    if(log.hasTitleEvent && !log.title && staleName(data))
      return uncertain('清空标题后旧文件名尚未同步，请在该会话续聊一轮后重新检查。')
    const title=log.title ? titleOf(log) : data.name
    let layout
    if(data.format===2) {
      try {layout=forkLayout(log,path.basename(source,'.jsonl'),data.forkDigest)}
      catch(e) {return uncertain(e.message)}
    }
    const [expected,usage]=documents(log,title,layout)
    const result={...compare(expected,actual),turns,warnings:log.warnings}
    if(result.differences.length) {
      const snapshot={...match,root,file,expected,actual,sourceStamp,mdStamp}
      const table=path.join(base,'Token消费记录',data.name+'.md')
      try {
        if(!await identity(path.dirname(table))) throw Error()
        snapshot.table=table
        snapshot.tableStamp=await signature(table)
        const stat=await fs.lstat(source)
        if(data.sourceMark!==stat.mtimeMs+':'+stat.size || data.cursor?.offset!==stat.size ||
          data.cursor.turns!==turns || data.outputs[1].stamp!==snapshot.tableStamp ||
          normalize(await fs.readFile(table,'utf8'))!==normalize(usage)) throw Error()
      } catch {
        result.blocked='用量表或续写进度尚未与源记录对齐。为避免重复计入用量，请先另存重建副本。'
      }
      result.snapshot=snapshot
    }
    return result
  } catch(e) {
    return uncertain(e.code==='ENOENT'?'找不到日志、状态文件或本地会话记录，请检查文件是否仍在。':
      '无法安全读取日志或会话状态。请检查文件权限、目录和状态文件格式。')
  }
}

const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function report(name,r,nonce) {
  const controls=nonce && r.snapshot ?
    '<nav><button id="diff">查看完整差异</button><button id="copy">另存重建副本</button>'+
    (r.blocked?'':'<button id="repair">修复原文件…</button>')+'</nav>'+
    (r.blocked?'<p>'+escape(r.blocked)+'</p>':'<p>修复会替换整份正文，包括手写批注。确认后先备份，保留最近 3 份。</p>')+
    '<script nonce="'+nonce+'">const api=acquireVsCodeApi();document.querySelectorAll("button").forEach(b=>b.onclick=()=>api.postMessage(b.id))</script>' : ''
  const scripts=controls?"script-src 'nonce-"+nonce+"';":''
  const color={'一致':'#168868','有差异':'#d77c24','无法确认':'#77859a'}[r.status]
  const diffs=(r.differences||[]).map(d=>'<section><h3>'+
    (d.line===1?'标题差异':'正文首处差异')+' · 第 '+d.line+' 行，第 '+d.column+' 列</h3>'+
    '<small>按源记录生成</small><pre>'+escape(d.expected)+'</pre>'+
    '<small>已保存的日志</small><pre>'+escape(d.actual)+'</pre></section>').join('')
  const summary=r.reason || ('源记录共 '+r.turns+' 轮。标题'+(r.titleChanged?'有差异':'一致')+
    '，正文'+(r.bodyChanged?'有差异':'一致')+'。')
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${scripts}">`+
    '<style>body{max-width:760px;margin:5vh auto;padding:0 7%;font:15px/1.75 var(--vscode-font-family);overflow-wrap:anywhere}'+
    'h1{font-size:26px;margin:14px 0 0}small,footer{color:var(--vscode-descriptionForeground)}'+
    'section{border-top:1px solid #8885;margin:22px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--vscode-textCodeBlock-background);padding:12px;margin:3px 0 12px}'+
    'nav{display:flex;gap:10px;flex-wrap:wrap}button{cursor:pointer;padding:8px 14px;border:0;border-radius:5px;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}'+
    '#copy{color:var(--vscode-button-foreground);background:var(--vscode-button-background)}button:hover{outline:1px solid var(--vscode-focusBorder)}'+
    'footer{margin-top:30px;font-size:13px}main{border-left:4px solid '+color+';padding-left:18px}</style></head><body>'+
    '<small>会话拾记　/　完整性检查</small><main><h1>'+r.status+'</h1>'+escape(name)+'</main><p>'+escape(summary)+'</p>'+
    diffs+(r.warnings||[]).map(w=>'<p>'+escape(w)+'</p>').join('')+
    (diffs?'<p>差异可能来自手动批注或同步延迟。请先保留原件，再对照 CodeBuddy 对话窗口。</p>':'')+
    controls+'<footer>检查只读，结果仅反映本地记录与正文的差异。修复前会额外核对用量表和续写进度。</footer></body></html>'
}
module.exports={inspect,report,compare,signature}
