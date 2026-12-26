'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash,randomUUID} = require('node:crypto')
const {read,sum,parse} = require('./journal')
const {createReadStream}=require('node:fs')
const {identify,usageCollector}=require('./fork')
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

// Render only the local marker. Parent files can change independently of this log.
function forkLayout(log,id,previous) {
  const edge=log.forkMarkers.length ? identify(log,id) : null
  const layout=edge?.kind==='fork' ? {
    index:edge.index, inherited:edge.inherited, shortId:edge.parentId.slice(0,8),
    digest:hash(JSON.stringify([edge.parentId,edge.requestId,edge.index,edge.inherited]))
  } : null
  if(previous && previous!==layout?.digest)
    throw Error('分叉标记缺失或与此前记录冲突，已保留原日志。')
  return layout
}

function bodyLines(log,i=0,layout=null) {
  const body=[]
  for (const [index,{message:m,turn,first}] of numberMessages(log.messages,i).entries()) {
    if (first) body.push('## 第 '+turn+' 轮')
    body.push(m.role==='user'?'### 用户':'### AI',m.body)
    if(layout && index+1===layout.index) body.push('---','> 以上为继承内容','---')
  }
  return body
}

const metrics = ['total_tokens','prompt_tokens','completion_tokens','prompt_cache_hit_tokens',
  'prompt_cache_miss_tokens','prompt_cache_write_tokens','completion_thinking_tokens','credit']
function rate(u) {
  return u.prompt_tokens>0 && u.prompt_cache_hit_tokens!=null ?
    (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%' : '未知'
}
function line(label,u) {
  return '| '+[label,...metrics.map(k=>u[k]??'未知'),rate(u)].join(' | ')+' |'
}

// Use only the current JSONL. A parent rename or deletion must not rewrite a saved table.
async function readForSync(file,cursor) {
  const collector=usageCollector()
  const log=await read(file,cursor?.offset||0,cursor?.recent,collector.collect)
  if(cursor) {
    log.needsHistory=collector.needsHistory(log)
  } else if(log.forkMarkers.length) {
    const edge=identify(log,path.basename(file,'.jsonl'))
    if(edge.kind==='fork') log.localUsage=collector.split(log,edge)
  }
  return log
}

function extendGroups(groups,log) {
  if(!groups) return
  const add=group=>({
    count:group.count+log.count,
    usage:group.count?sum([group.usage,log.usage]):log.usage,
    pending:false
  })
  return {...groups,added:add(groups.added),total:add(groups.total)}
}

function summaryHeader(name,groups) {
  const warning=groups?.issues.length?'> 待核实：以下汇总仅含可确认的调用。\n\n':
    groups?.total.pending?'> 部分用量待记录，以下为已记录的部分。\n\n':''
  const note=groups?'> 按本地分叉标记统计。路径累计包含继承消耗，请勿与父会话相加。\n\n':''
  return '# '+name+' · Token 消费记录\n\n'+note+warning+'## 用量汇总\n\n| 字段 | 值 |\n| :--- | ---: |\n'
}
function summary(u,groups) {
  const rows=[]
  if(groups) {
    for(const [name,g] of [['本支新增',groups.added],['继承',groups.inherited],['路径累计',groups.total]]) {
      const v=g.usage,waiting=g.pending && !g.count
      rows.push([name+' Token',waiting?'待记录':v.total_tokens],
        [name+'积分',waiting?'待记录':v.credit],
        [name+'缓存命中率',waiting?'待记录':v.prompt_tokens===0?'—':rate(v)])
    }
    u=groups.total.usage
  } else rows.push(['总消耗 Token',u.total_tokens],['缓存命中率',rate(u)],['消耗积分',u.credit])
  const prefix=groups?'累计':''
  rows.push(...[
    ['输入 Token',u.prompt_tokens],['输出 Token',u.completion_tokens],
    ['缓存命中 Token',u.prompt_cache_hit_tokens],['缓存未命中 Token',u.prompt_cache_miss_tokens],
    ['缓存写入 Token',u.prompt_cache_write_tokens],['思考 Token',u.completion_thinking_tokens]
  ].map(([label,value])=>[prefix+label,value]))
  return rows.map(([label,value])=>{
    const text=typeof value==='number'?value.toLocaleString('en-US',{maximumFractionDigits:8}):value??'未知'
    // Markdown ignores padding inside a cell. Keep the UTF-8 row size stable.
    return '| '+label+' | '+text+' '.repeat(Math.max(1,25-Buffer.byteLength(text)))+'|\n'
  }).join('')
}

function documents(log,name,layout=null) {
  const groups=log.localUsage
  const body = ['# '+name]
  if(layout) body.push('> 分支会话 · 按本地标记  \n> 父会话 ID：'+layout.shortId+'  \n> 继承轮数：'+layout.inherited+' 轮')
  body.push(...log.warnings.map(w=>'> '+w))
  const lines=bodyLines(log,0,layout)
  let notice=log.partial?'部分记录缺失，仅汇总已识别的调用。':'按请求汇总已记录的模型调用。'
  if(groups?.issues.length) notice='待核实：'+groups.issues.join('、')+'。汇总仅含可确认的调用，下方原始请求明细可能与汇总不同。'
  else if(groups?.total.pending) notice='部分请求用量待记录，当前仅汇总已收到的用量。'
  const stats = [summaryHeader(name,groups)+summary(log.usage,groups),'## 请求明细','',
    notice,'',
    '| 请求 | 总 Token | 输入 | 输出 | 缓存命中 | 未命中 | 写入 | 思考 | 积分 | 命中率 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...log.rounds.map((u,n)=>line(n+1,u))]
  return [body.concat(lines).join('\n\n')+'\n',stats.join('\n')+'\n']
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

// v2.1 could record the fallback title without moving either Markdown file.
function staleName(record) {
  if(!record?.title || record.name===record.title) return false
  return !record.name.startsWith(record.title) ||
    !/^ \((?:[2-9]|[1-9]\d+)\)$/.test(record.name.slice(record.title.length))
}

// Only reuse a destination that resolves to this very directory entry.
// Distinct files (even hard links or identical content) must keep their names.
async function sameEntry(file,previous,stat) {
  if(!previous || !stat?.isFile()) return false
  if(file===previous) return true
  const before=await info(previous)
  if(!before?.isFile() || before.dev!==stat.dev || before.ino!==stat.ino) return false
  return await fs.realpath(file)===await fs.realpath(previous)
}

async function availableName(title,paths,previous) {
  for(let i=1;;i++) {
    const name=i===1?title:title+' ('+i+')'
    const files=paths(name)
    const occupied=await Promise.all(files.map(async(file,index)=>{
      const stat=await info(file)
      return stat && !await sameEntry(file,previous?.[index],stat)
    }))
    if(!occupied.some(Boolean)) return name
  }
}

async function publish(root,id,log,state,sourceMark,cursor) {
  await state.ensure()
  const dirs = await outputDirs(root)
  const key = sessionKey(root,id)
  const old = await state.get(key)
  const title = titleOf(log)
  const paths = n=>dirs.map(dir=>path.join(dir,n+'.md'))
  const previous=old && paths(old.name)
  const rename=old && log.hasTitleEvent && (old.title!==title || staleName(old))
  if (rename) {
    for (const [i,file] of previous.entries()) {
      const stat = await info(file)
      if (stat && (!stat.isFile() || !await inc.matches(file,old,i))) {
        throw Error('原日志已有手动修改，已保留：'+file)
      }
    }
  }
  const name=(!old || rename)?await availableName(title,paths,previous):old.name
  const files = paths(name)
  const layout=forkLayout(log,path.basename(id,'.jsonl'),old?.forkDigest)
  const texts = documents(log,log.title?title:name,layout)
  const digests = texts.map(hash)
  // Validate both targets before replacing either document.
  for (const [i,file] of files.entries()) {
    const stat=await info(file)
    if (!stat) continue
    if (!stat.isFile()) throw Error('不是常规文件：'+file)
    if (rename && !await sameEntry(file,previous[i],stat)) throw Error('目标已被占用，已保留：'+file)
    if (old && await inc.matches(file,old,i)) continue
    if (hash(await fs.readFile(file))!==digests[i]) throw Error('文件已被手动修改，已停止覆盖：'+file)
  }
  for (const [i,file] of files.entries()) {
    await state.guard()
    const stat = await info(file)
    if (stat) {
      if (!stat.isFile()) throw Error('不是常规文件：'+file)
      if (rename && !await sameEntry(file,previous[i],stat)) throw Error('目标已被占用，已保留：'+file)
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
  const summaryOffset=Buffer.byteLength(summaryHeader(log.title?title:name,log.localUsage))
  await state.update(key,{format:2,forkDigest:layout?.digest,usageFormat:log.localUsage?2:undefined,usageGroups:log.localUsage,name,digests,title,sourceMark,syncedAt:Date.now(),cursor,summaryOffset,outputs:await inc.outputs(files)})
  if (rename) {
    for (const [i,file] of previous.entries()) {
      await state.guard()
      const stat=await info(file)
      if (!stat?.isFile() || await sameEntry(file,files[i],stat)) continue
      if (await inc.matches(file,old,i)) await fs.unlink(file)
    }
  }
  return files
}

// Volatile evidence for the first post-reset reply. Never use this as a write cursor.
function replyBoundary({offset,sourceId,edge,turns,recent}) {
  return {offset,sourceId,edge,turns,keys:new Set((recent?.keys||[]).map(k=>hash(String(k))))}
}

async function baseline(file,stat,offset=stat.size) {
  return replyBoundary({offset,sourceId:stat.dev+':'+stat.ino,edge:await inc.edge(file,offset)})
}

async function newReply(file,stat,base,log) {
  const last=log.messages.at(-1)
  const questions=log.messages.filter(m=>m.role==='user')
  const question=questions.at(-1)
  if(!question || last?.role!=='assistant' || log.unknown) return false
  // Replaying an old response, even with a new event ID, is not a new turn.
  const key=question.key
  if(key && base.keys.has(hash(String(key)))) return false
  if(last.key && base.keys.has(hash(String(last.key)))) return false
  const sameFile=base.sourceId===stat.dev+':'+stat.ino
  const appended=sameFile && stat.size>base.offset && await inc.edge(file,base.offset)===base.edge
  if(appended) {
    const tail=await read(file,base.offset)
    if(tail.invalid || tail.messages.at(-1)?.role!=='assistant') return false
    const asked=tail.messages.some(m=>m.role==='user')
    if(!asked && !base.waiting) {
      // A startup boundary may fall between the question and its answer.
      // Read the previous prefix only on this ambiguous first change.
      if(base.turns!=null || !base.offset) return false
      const prefix=await parse(createReadStream(file,{encoding:'utf8',end:base.offset-1}))
      if(prefix.invalid || prefix.messages.at(-1)?.role!=='user') return false
    }
    if(base.turns!=null && !base.waiting && questions.length<=base.turns) return false
    return true
  }
  // A rewrite invalidates byte offsets. Only trust a new matched request on
  // the same source, with no rollback in the number of turns.
  return sameFile && base.keys.size>0 && !!key && last.key===key && questions.length>=base.turns
}

function monitor({root,library,since=Date.now(),signal=()=>{},onError,active=()=>true}) {
  const known = new Map(),boundaries=new Map()
  const expected = projectName(root)
  let busy = false
  let generation
  async function check(file,state) {
    const stat = await info(file)
    if (!stat?.isFile() || !stat.size) return
    const mark = stat.mtimeMs+':'+stat.size
    const prev = known.get(file)
    if(prev?.resetAt!=null) {
      // The last poll already observed these bytes before the user reset.
      // Do not replay them when the next change is only a title or usage event.
      const offset=Math.min(prev.resetAt,stat.size)
      boundaries.set(file,await baseline(file,stat,offset))
      delete prev.resetAt
    }
    if (prev?.done===mark) return
    if (!prev && stat.mtimeMs<since) {
      const managed=await state.get(sessionKey(root,path.basename(file)))
      if (managed?.syncedAt && !managed.pending) {
        signal(null,'历史','',{root,id:path.basename(file,'.jsonl'),time:managed.syncedAt})
      }
      if (!managed || (managed.sourceMark===mark && managed.summaryOffset!=null)) {
        boundaries.set(file,managed?.cursor?replyBoundary(managed.cursor):await baseline(file,stat))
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
    const gate=!old && !!prev.done
    const boundary=boundaries.get(file)
    const files=old && ['日志','Token消费记录'].map(dir=>path.join(root,'会话日志',dir,old.name+'.md'))
    if (old) {
      const base=path.join(root,'会话日志')
      for (const dir of [base,...files.map(f=>path.dirname(f))]) {
        const entry=await info(dir)
        if (entry && !entry.isDirectory()) throw Error('日志目录不可用或为链接：'+dir)
      }
    }
    // Older files keep their original layout until the next full sync.
    const groups=old?.usageGroups
    const resumable=!old?.forkDigest || (old.usageFormat===2 && groups &&
      !groups.issues.length && !groups.total.pending)
    let delta=old?.format===2 && !staleName(old) && resumable && await inc.canResume(file,stat,old,files)
    let log=await readForSync(file,delta?old.cursor:undefined)
    // A header edit, a correction to an earlier request or late usage needs
    // the existing full renderer. Unfinished turns never advance the cursor.
    if (delta && !log.needsHistory && !log.invalid && !log.hasTitleEvent && !log.forkMarkers.length &&
        (log.messages.at(-1)?.role==='user' || (!log.messages.length && !log.overlap))) {
      known.set(file,{done:mark})
      return
    }
    if (delta && (log.needsHistory || log.forkMarkers.length || log.hasTitleEvent || log.overlap || log.warnings.length ||
        (old.forkDigest && (log.partial || log.unknown || log.messages[0]?.role==='assistant')) ||
        (!old.cursor.partial && log.partial))) {
      delta=false
      log=await readForSync(file)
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
    const waitingForFirst=!old && log.messages.at(-1)?.role!=='assistant'
    if(waitingForFirst || (gate && (!boundary || !await newReply(file,stat,boundary,log)))) {
      // Rebase after metadata changes or truncation, including a pending prompt
      // without request IDs. An unconfirmed prompt is never a completed request.
      const next=await baseline(file,stat)
      const pending=log.messages.at(-1)?.role==='user'
      const keys=log.recent.keys.filter(k=>!pending || k!==log.messages.at(-1).key)
      next.keys=new Set([...(boundary?.keys||[]),...keys.map(k=>hash(String(k)))].slice(-64))
      next.turns=log.messages.filter(m=>m.role==='user').length
      next.waiting=pending
      const latest=await info(file)
      if(!latest || latest.mtimeMs+':'+latest.size!==mark || !active()) return
      boundaries.set(file,next)
      known.set(file,{done:mark})
      return
    }
    if(gate) {
      const latest=await info(file)
      if(!latest || latest.mtimeMs+':'+latest.size!==mark || !active()) return
    }
    let incremental,nextGroups,previousSummary,newSummary
    if (delta && log.messages.at(-1)?.role==='assistant') {
      incremental=await inc.checkpoint(file,stat,log,old.cursor)
      nextGroups=extendGroups(groups,log)
      previousSummary=summary(old.cursor.usage,groups)
      newSummary=summary(incremental.usage,nextGroups)
      if (Buffer.byteLength(newSummary)!==Buffer.byteLength(previousSummary)) {
        log=await readForSync(file)
        if (log.invalid || (await info(file))?.size!==stat.size || !active()) return
        delta=false
      }
    }
    if (delta && incremental) {
      signal(key,'忙碌','正在同步',{root})
      const prev=old.cursor
      const cursor=incremental
      const body='\n'+bodyLines(log,prev.turns).join('\n\n')+'\n'
      const stats=log.rounds.map((u,i)=>line(prev.requests+i+1,u)+'\n').join('')
      const next={format:old.format,forkDigest:old.forkDigest,usageFormat:old.usageFormat,usageGroups:nextGroups,name:old.name,title:old.title,sourceMark:mark,syncedAt:Date.now(),cursor,summaryOffset:old.summaryOffset}
      await inc.append(files,key,state,old,next,[body,stats],previousSummary,newSummary)
      boundaries.set(file,replyBoundary(cursor))
      signal(key,'同步','',{root,id:path.basename(id,'.jsonl'),file:files[0]})
    } else if (!delta && log.messages.at(-1)?.role==='assistant' && log.messages.some(m=>m.role==='user')) {
      const cursor=await inc.checkpoint(file,stat,log)
      if (old?.cursor && cursor.turns<old.cursor.turns) {
        known.set(file,{done:mark})
        throw Error('源会话轮数变少，已保留原日志。')
      }
      signal(key,'忙碌',old?'正在同步':'正在初始化',{root})
      const saved=await publish(root,id,log,state,mark,cursor)
      boundaries.set(file,replyBoundary(cursor))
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
        for (const [file,last] of known) {
          if(last.pending) known.set(file,{done:last.pending,resetAt:Number(last.pending.split(':')[1])})
        }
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

module.exports={start,monitor,staleName,readForSync,documents,forkLayout,titleOf,sessionKey,projectName,fold}
