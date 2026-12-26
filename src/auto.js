'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash,randomUUID} = require('node:crypto')
const {read} = require('./journal')
const inc = require('./increment')
const {numberMessages}=require('./export')
const {store,exclusive} = require('./state')
const hash = text=>createHash('sha256').update(text).digest('hex')
const fold = s=>process.platform==='win32'?s.toLowerCase():s

const projectName=root=>fold(path.resolve(root).replace(/[:\\/]+/g,'-'))
const sessionKey=(root,id)=>hash(root+'\0'+id)

function titleOf(log) {
  const raw = log.title || log.messages.find(m=>m.role==='user')?.body.split('\n')[0] || ''
  const clean = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim()
  const name = [...clean].slice(0,52).join('').replace(/[. ]+$/,'') || '未命名会话'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)?'_'+name:name
}

function bodyLines(log,i=0) {
  const body=[]
  for (const {message:m,turn,first} of numberMessages(log.messages,i)) {
    if (first) body.push('## 第 '+turn+' 轮')
    body.push(m.role==='user'?'### 用户':'### AI',m.body)
  }
  return body
}

function line(label,u) {
  const metrics = ['total_tokens','prompt_tokens','completion_tokens','prompt_cache_hit_tokens',
    'prompt_cache_miss_tokens','prompt_cache_write_tokens','completion_thinking_tokens','credit']
  const rate = u.prompt_tokens>0 && u.prompt_cache_hit_tokens!=null ?
      (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%' : '未知'
  return '| '+[label,...metrics.map(k=>u[k]??'未知'),rate].join(' | ')+' |'
}

function documents(log,name) {
  const body = ['# '+name,...log.warnings.map(w=>'> '+w),...bodyLines(log)]
  const stats = ['# '+name+' · Token 消费记录','',
    log.partial?'部分记录缺失，仅汇总已识别的调用。':'按请求汇总已记录的模型调用。','',
    '| 请求 | 总 Token | 输入 | 输出 | 缓存命中 | 未命中 | 写入 | 思考 | 积分 | 命中率 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...log.rounds.map((u,n)=>line(n+1,u)),line('合计',log.usage)]
  return [body.join('\n\n')+'\n',stats.join('\n')+'\n']
}

async function info(file) {
  try {return await fs.lstat(file)} catch(e){if(e.code!=='ENOENT') throw e}
}
async function directory(dir) {
  await fs.mkdir(dir).catch(e=>{if(e.code!=='EEXIST') throw e})
  if (!(await info(dir))?.isDirectory()) throw Error('日志目录不可用或为链接：'+dir)
}
async function outputDirs(root) {
  const base = path.join(root,'会话日志')
  const dirs = ['日志','Token消费记录'].map(n=>path.join(base,n))
  for (const dir of dirs) await directory(dir)
  return dirs
}

async function publish(root,id,log,state,sourceMark,cursor) {
  await state.ensure()
  const dirs = await outputDirs(root)
  const key = sessionKey(root,id)
  const old = await state.get(key)
  const title = titleOf(log)
  let name = old?.name || title
  const paths = n=>dirs.map(dir=>path.join(dir,n+'.md'))
  const rename = old && log.title && old.title!==title
  if (!old || rename) {
    name=title
    for(let i=2;(await Promise.all(paths(name).map(info))).some(Boolean);i++) name=title+' ('+i+')'
  }
  if (rename) {
    for (const [i,file] of paths(old.name).entries()) {
      const stat = await info(file)
      if (stat && (!stat.isFile() || !await inc.matches(file,old,i))) {
        throw Error('原日志已有手动修改，已保留：'+file)
      }
    }
  }
  const files = paths(name)
  const texts = documents(log,log.title?title:name)
  const digests = texts.map(hash)
  // Validate both targets before replacing either document.
  for (const [i,file] of files.entries()) {
    const stat=await info(file)
    if (!stat) continue
    if (!stat.isFile()) throw Error('不是常规文件：'+file)
    if (old && await inc.matches(file,old,i)) continue
    if (hash(await fs.readFile(file))!==digests[i]) throw Error('文件已被手动修改，已停止覆盖：'+file)
  }
  for (const [i,file] of files.entries()) {
    await state.guard()
    const stat = await info(file)
    if (stat) {
      if (!stat.isFile()) throw Error('不是常规文件：'+file)
      const current = hash(await fs.readFile(file))
      if (current===digests[i]) continue
      if (!old || !await inc.matches(file,old,i)) throw Error('文件已被手动修改，已停止覆盖。请将手改文件另存并移出原位置：'+file)
      const tmp = file+'.'+randomUUID()+'.tmp'
      await fs.writeFile(tmp,texts[i],{flag:'wx'})
      try {await fs.rename(tmp,file)} finally {await fs.rm(tmp,{force:true})}
    } else {
      await fs.writeFile(file,texts[i],{flag:'wx'})
    }
  }
  const footerBytes=Buffer.byteLength(line('合计',cursor.usage)+'\n')
  await state.update(key,{name,digests,title,sourceMark,syncedAt:Date.now(),cursor,footerBytes,outputs:await inc.outputs(files)})
  if (rename) {
    for (const [i,file] of paths(old.name).entries()) {
      if ((await info(file))?.isFile() && await inc.matches(file,old,i)) await fs.unlink(file)
    }
  }
  return files
}

function monitor({root,library,since=Date.now(),signal=()=>{},onError,active=()=>true}) {
  const known = new Map()
  const expected = projectName(root)
  let busy = false
  let generation
  async function check(file,state) {
    const stat = await info(file)
    if (!stat?.isFile() || !stat.size) return
    const mark = stat.mtimeMs+':'+stat.size
    const prev = known.get(file)
    if (prev?.done===mark) return
    if (!prev && stat.mtimeMs<since) {
      const managed=await state.get(sessionKey(root,path.basename(file)))
      if (managed?.syncedAt && !managed.pending) {
        signal(null,'历史','',{root,id:path.basename(file,'.jsonl'),time:managed.syncedAt})
      }
      if (!managed || managed.sourceMark===mark) {
        known.set(file,{done:mark})
        return
      }
    }
    // Wait for a stable poll before processing a burst of writes.
    if (prev?.pending!==mark) {
      known.set(file,{pending:mark,done:prev?.done})
      return
    }
    const id=path.basename(file)
    const key=sessionKey(root,id)
    const old=await state.get(key)
    // An unmanaged session needs a new assistant reply, not just a metadata edit.
    if (!old && prev.done) {
      const previousSize=Number(prev.done.split(':')[1])
      if (stat.size>previousSize) {
        const added=await read(file,previousSize)
        if (!added.invalid && !added.messages.some(m=>m.role==='assistant')) {
          known.set(file,{done:mark})
          return
        }
      }
    }
    const files=old && ['日志','Token消费记录'].map(dir=>path.join(root,'会话日志',dir,old.name+'.md'))
    if (old) {
      const base=path.join(root,'会话日志')
      for (const dir of [base,...files.map(f=>path.dirname(f))]) {
        const entry=await info(dir)
        if (entry && !entry.isDirectory()) throw Error('日志目录不可用或为链接：'+dir)
      }
    }
    let delta=await inc.canResume(file,stat,old,files)
    let log=delta ? await read(file,old.cursor.offset,old.cursor.recent) : await read(file)
    // A header edit, a correction to an earlier request or late usage needs
    // the existing full renderer. Unfinished turns never advance the cursor.
    if (delta && !log.invalid && !log.hasTitleEvent &&
        (log.messages.at(-1)?.role==='user' || (!log.messages.length && !log.overlap))) {
      known.set(file,{done:mark})
      return
    }
    if (delta && (log.hasTitleEvent || log.overlap || log.warnings.length ||
        (!old.cursor.partial && log.partial))) {
      delta=false
      log=await read(file)
    }
    const after = await info(file)
    if (!after || after.mtimeMs+':'+after.size!==mark || !active()) return
    if (log.cwd && fold(path.resolve(log.cwd))!==fold(path.resolve(root))) {
      known.set(file,{done:mark})
      return
    }
    if (log.invalid) {
      known.set(file,{done:mark})
      throw Error('会话含未解析的行，已保留上次记录，等待源文件更新。')
    }
    if (delta && log.messages.at(-1)?.role==='assistant') {
      signal(key,'忙碌','正在同步',{root})
      const prev=old.cursor
      const cursor=await inc.checkpoint(file,stat,log,prev)
      const footer=line('合计',cursor.usage)+'\n'
      const body='\n'+bodyLines(log,prev.turns).join('\n\n')+'\n'
      const stats=log.rounds.map((u,i)=>line(prev.requests+i+1,u)+'\n').join('')+footer
      const next={name:old.name,title:old.title,sourceMark:mark,syncedAt:Date.now(),cursor,footerBytes:Buffer.byteLength(footer)}
      await inc.append(files,key,state,old,next,[body,stats])
      signal(key,'同步','',{root,id:path.basename(id,'.jsonl'),file:files[0]})
    } else if (!delta && log.messages.at(-1)?.role==='assistant' && log.messages.some(m=>m.role==='user')) {
      const cursor=await inc.checkpoint(file,stat,log)
      if (old?.cursor && cursor.turns<old.cursor.turns) {
        known.set(file,{done:mark})
        throw Error('源会话轮数变少，已保留原日志。')
      }
      signal(key,'忙碌',old?'正在同步':'正在初始化',{root})
      const saved=await publish(root,id,log,state,mark,cursor)
      signal(key,'同步','',{root,id:path.basename(id,'.jsonl'),file:saved[0]})
    }
    known.set(file,{done:mark})
  }
  return async function scan() {
    if (busy || !active()) return
    busy=true
    try {
      const state=await store(root,active)
      if (generation && generation!==state.generation) {
        signal(root,'清空')
        // Keep only the source boundary to distinguish a rename from a new turn.
        for (const [file,last] of known) known.set(file,{done:last.pending || last.done})
      }
      generation=state.generation
      const dirs = await fs.readdir(library,{withFileTypes:true}).catch(e=>{
        if (e.code==='ENOENT') return []
        throw e
      })
      for (const dir of dirs) {
        if (!dir.isDirectory() || fold(dir.name)!==expected) continue
        const folder=path.join(library,dir.name)
        for (const entry of await fs.readdir(folder,{withFileTypes:true})) {
          if (!active()) return
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
          const key=sessionKey(root,entry.name)
          try {await exclusive(key,()=>check(path.join(folder,entry.name),state),true)}
          catch(e){signal(key,'错误',e.message,{root});onError(e)}
        }
      }
      generation=state.generation
    } catch(e){signal(root,'错误',e.message,{root});onError(e)} finally {busy=false}
  }
}

function start(vscode,context,notify=()=>{}) {
  const ws = vscode.workspace
  let stop=()=>{}
  function reset() {
    stop()
    if (!ws.isTrusted || !ws.getConfiguration('journal').get('autoSave',true)) return
    const library = path.join(require('node:os').homedir(),'.codebuddy','projects')
    let active=true
    const reported=new Set()
    const timers=[]
    stop=()=>{active=false;timers.forEach(clearInterval)}
    for (const folder of ws.workspaceFolders || []) {
      if (folder.uri.scheme!=='file') continue
      const scan=monitor({root:folder.uri.fsPath,library,active:()=>active,
        signal:(...args)=>{if(active) notify(...args)},
        onError:e=>{
          if (reported.has(e.message)) return
          reported.add(e.message)
          vscode.window.showWarningMessage('会话拾记 · 自动记录失败：'+e.message)
        }})
      void scan()
      timers.push(setInterval(scan,2500))
    }
  }
  context.subscriptions.push(ws.onDidChangeWorkspaceFolders(reset),
    ws.onDidChangeConfiguration(e=>{if(e.affectsConfiguration('journal.autoSave')) reset()}),
    {dispose:()=>stop()})
  reset()
}

module.exports={start,monitor,documents,titleOf,sessionKey,projectName,fold}
