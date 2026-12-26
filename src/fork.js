'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {read,sum,fields}=require('./journal')
const {numberMessages}=require('./export')
const {shortIds,idsOf}=require('./identity')

const validId=id=>typeof id==='string' && /^[a-z0-9_-]{1,160}$/i.test(id)
const unknown=reason=>({kind:'unknown',reason})
const turns=messages=>numberMessages(messages).at(-1)?.turn||0

// Only a full snapshot has enough context to interpret a fork marker.
function identify(log,id) {
  const markers=log.forkMarkers
  if(log.invalid || log.unknown) return unknown('源记录有损坏或未识别的消息，无法确认分叉位置。')
  if(!markers.length) {
    if(log.messages[0]?.role!=='user') return unknown('记录开头不完整，无法判断是否分叉。')
    return {kind:'root',inherited:0,added:turns(log.messages)}
  }
  if(markers.length!==1) return unknown('存在多个来源标记，无法唯一确定直接父会话。')
  const {parentId,index}=markers[0]
  if(!validId(parentId) || id.toLowerCase()===parentId.toLowerCase())
    return unknown('父会话标识无效或指向自身。')
  const before=log.messages.slice(0,index)
  const after=log.messages.slice(index)
  const last=before.at(-1)
  if(before[0]?.role!=='user' || last?.role!=='assistant' || !last.key ||
      (after.length && after[0].role!=='user'))
    return {...unknown('分叉标记不在完整轮次之间，或缺少分叉请求标识。'),parentId}
  const inherited=turns(before)
  return {kind:'fork',parentId,index,requestId:last.key,inherited,added:turns(after)}
}

async function stable(file) {
  const s=await fs.lstat(file)
  if(!s.isFile()) throw Error('不是常规会话文件。')
  return [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
}

const maxDepth=64

function matchesPrefix(child,parent,index) {
  if(parent.invalid || parent.unknown || parent.messages.length<index) return false
  const next=parent.messages[index]
  if(next && next.role!=='user') return false
  for(let i=0;i<index;i++) {
    const a=child.messages[i], b=parent.messages[i]
    if(a.role!==b.role || a.body!==b.body || a.key!==b.key) return false
  }
  return true
}

function nodeFor(log,id) {
  return {id,title:log.title,...identify(log,id)}
}

// Walk child -> parent, then expose the verified portion in reading order.
// The chain stores metadata only. Never concatenate ancestors' messages.
async function lineage(file,log) {
  const current=nodeFor(log,path.basename(file,'.jsonl'))
  const chain=[current],seen=new Set([current.id.toLowerCase()])
  const stamps=[]
  let child=log,edge=current
  while(edge.kind==='fork') {
    const parentId=edge.parentId
    if(seen.has(parentId.toLowerCase())) {
      current.cycle=true
      edge.reason='检测到循环引用，已停止追溯。'
      break
    }
    if(chain.length>maxDepth) {
      edge.reason='已达到单次追溯上限，未确认更早来源。'
      break
    }
    seen.add(parentId.toLowerCase())
    const source=path.join(path.dirname(file),parentId+'.jsonl')
    try {
      const stamp=await stable(source)
      const parent=await read(source)
      if(!matchesPrefix(child,parent,edge.index) || await stable(source)!==stamp) {
        Object.assign(edge,unknown('父会话内容与继承区不一致或仍在变化，无法核实分叉点。'))
        break
      }
      stamps.push({source,stamp})
      edge.verified=true
      edge.parentTitle=parent.title
      edge.point=edge.inherited
      edge=nodeFor(parent,parentId)
      chain.push(edge)
      child=parent
    } catch {
      edge.verified=false
      edge.reason='无法读取同目录中的父会话。仅保留已知路径，未核实的继承来源不作推断。'
      break
    }
  }
  // A previously read parent may change while a more distant ancestor loads.
  for(let i=0;i<stamps.length;i++) {
    const {source,stamp}=stamps[i]
    if(await stable(source).catch(()=>null)!==stamp) {
      chain.splice(i+1)
      edge=chain[i]
      edge.verified=false
      delete edge.point
      delete edge.parentTitle
      edge.reason='追溯期间父记录发生变化，请刷新。'
      break
    }
  }
  const complete=edge.kind==='root'
  const origins=Array(turns(log.messages)).fill(null)
  // Only a prefix of each parent survives the next fork. Once attributed,
  // an origin is never overwritten by a more distant ancestor.
  let limit=origins.length
  for(const node of chain) {
    if(node.kind==='unknown') break
    const inherited=Math.min(limit,node.inherited)
    origins.fill(node.id,inherited,limit)
    limit=inherited
    if(!limit || !node.verified) break
  }
  return {...current,complete,rootId:complete?edge.id:null,
    depth:complete?chain.length-1:null,origins,
    reason:edge.reason,path:chain.reverse().map(({id,title,point})=>({id,title,point}))}
}

// Keep one record per call and discard conflicting copies.
function usageCollector() {
  const calls=new Map(),issues=new Set()
  function collect({conversationRequestId:key,messageId,rawUsage}) {
    if(!key || !messageId) {issues.add('调用缺少标识');return}
    const id=JSON.stringify([key,messageId])
    const prior=calls.get(id)
    if(!calls.has(id)) calls.set(id,{key,usage:rawUsage})
    else if(prior && fields.some(field=>prior.usage[field]!==rawUsage[field])) {
      calls.set(id,null)
      issues.add('同一调用的用量不一致')
    }
  }

  // The caller chooses whether local evidence or a verified parent is required.
  function split(log,b) {
    // A late usage event still belongs to the original user request.
    const requests=new Map()
    for(const [i,m] of log.messages.entries()) {
      if(m.role!=='user') continue
      if(!m.key) {issues.add('提问缺少请求标识');continue}
      const side=i<b.index?'inherited':'added'
      if(requests.has(m.key) && requests.get(m.key)!==side) {
        requests.set(m.key,null)
        issues.add('同一请求横跨分叉点')
      } else requests.set(m.key,side)
    }
    const groups={inherited:[],added:[]},pending=new Map(requests)
    for(const call of calls.values()) {
      if(!call) continue
      const side=requests.get(call.key)
      if(!side) {
        if(side===undefined) issues.add('部分调用无法匹配提问')
        continue
      }
      groups[side].push(call.usage)
      pending.delete(call.key)
    }
    const waiting=new Set(pending.values())
    if(log.messages.at(-1)?.role==='user') waiting.add('added')
    function group(list,awaiting,empty=false) {
      const usage=sum(list)
      if(empty && !issues.size && !waiting.size)
        for(const field of fields) usage[field]=0
      return {usage,count:list.length,pending:awaiting && !issues.size}
    }
    return {
      added:group(groups.added,waiting.has('added'),!b.added),
      inherited:group(groups.inherited,waiting.has('inherited')),
      total:group(groups.inherited.concat(groups.added),waiting.size>0),
      issues:[...issues]
    }
  }
  // Recent IDs are bounded. Even a very old request can receive a late tool call.
  function needsHistory(log) {
    if(issues.size || calls.size!==log.count) return true
    const keys=new Set(log.messages.filter(m=>m.role==='user').map(m=>m.key))
    for(const call of calls.values()) if(!keys.has(call.key)) return true
    return false
  }
  return {collect,split,needsHistory}
}

async function readPreview(file) {
  const stamp=await stable(file)
  const collector=usageCollector()
  const log=await read(file,0,undefined,collector.collect)
  log.previewStamp=stamp
  log.branch=await lineage(file,log)
  if(stamp!==await stable(file)) log.branch=unknown('会话在读取期间发生变化，请刷新。')
  const b=log.branch
  if(b.kind==='fork' && b.verified && !b.cycle) log.branchUsage=collector.split(log,b)
  return log
}

// Only enumerate a direct project directory in the local CodeBuddy library.
function inLibrary(file,library) {
  const dir=path.dirname(path.resolve(file))
  return path.relative(path.resolve(library),path.dirname(dir))==='' &&
    file.endsWith('.jsonl') && validId(path.basename(file,'.jsonl'))
}

// Remember a compact signature of the visible prefix, never a path from a Webview.
// Title changes and new turns can coexist with the same conversation identity.
function bookmark(id,log,length=log.messages.length) {
  const hash=createHash('sha256')
  hash.update(JSON.stringify(log.forkMarkers))
  for(let i=0;i<length;i++) {
    const {role,key,body}=log.messages[i]
    hash.update(JSON.stringify([role,key,body]))
  }
  return {id,length,digest:hash.digest('hex')}
}

async function destination(file,current,library,target) {
  const dir=path.dirname(file)
  const invalid='关联会话已变化，请刷新后重试。'
  if(!inLibrary(file,library) || !validId(target.id) || !(await fs.lstat(dir)).isDirectory())
    throw Error(invalid)
  const source=path.join(dir,target.id+'.jsonl')
  const next=await readPreview(source)
  const b=next.branch,from=current.branch
  if(next.invalid || next.unknown || !next.messages.length || b.id!==target.id || next.messages.length<target.length ||
      bookmark(target.id,next,target.length).digest!==target.digest) throw Error(invalid)
  if(target.group) {
    if(await stable(file)!==current.previewStamp || b.cycle) throw Error(invalid)
    if(target.group==='parent') {
      if(!from.verified || from.parentId!==b.id || !matchesPrefix(current,next,from.index)) throw Error(invalid)
    } else {
      if(!b.verified || b.point!==target.point) throw Error(invalid)
      if(target.group==='children') {
        if(b.parentId!==from.id || !matchesPrefix(next,current,b.index)) throw Error(invalid)
      } else if(!from.verified || b.parentId!==from.parentId ||
        (b.requestId===from.requestId)!==(target.group==='same')) throw Error(invalid)
    }
  }
  return {source,next}
}

async function related(file,log,library,cancelled=()=>false,targets) {
  const dir=path.dirname(file), b=log.branch
  if(!inLibrary(file,library) || !(await fs.lstat(dir)).isDirectory())
    throw Error('仅支持本机会话库中的项目。')
  const changed='会话已变化，请刷新预览后重试。'
  if(!b?.id || b.id!==path.basename(file,'.jsonl') || await stable(file)!==log.previewStamp)
    throw Error(changed)
  const entries=await fs.readdir(dir,{withFileTypes:true})
  const labels=shortIds(idsOf(entries))
  const result={children:[],same:[],different:[],skipped:0}
  const ancestors=new Set(b.path.map(n=>n.id.toLowerCase()))
  let parent,parentFile,parentStamp
  if(b.verified && !b.cycle) {
    parentFile=path.join(dir,b.parentId+'.jsonl')
    parentStamp=await stable(parentFile)
    parent=await read(parentFile)
    if(!matchesPrefix(log,parent,b.index) || parent.title!==b.parentTitle ||
       identify(parent,b.parentId).parentId?.toLowerCase()===b.id.toLowerCase()) throw Error(changed)
    result.parent={id:b.parentId,title:parent.title,point:b.point,short:labels.get(b.parentId),
      total:turns(parent.messages),time:Number(parentStamp.split(':')[3])}
    targets?.set(b.parentId,{...bookmark(b.parentId,parent),group:'parent',point:b.point})
  } else if(b.kind!=='root') result.unverified=true

  // One pass, keeping only the two relevant groups and no candidate bodies.
  const stamps=[]
  for(const entry of entries) {
    if(cancelled()) return
    if(!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const id=entry.name.slice(0,-6)
    if(!validId(id) || ancestors.has(id.toLowerCase())) continue
    const source=path.join(dir,entry.name)
    try {
      const stamp=await stable(source)
      const candidate=await read(source)
      const edge=identify(candidate,id)
      if(edge.kind!=='fork') {
        if(edge.kind==='unknown' && (candidate.messages.length || candidate.invalid || candidate.forkMarkers.length)) result.skipped++
        continue
      }
      const child=edge.parentId===b.id
      if(!child && (!parent || edge.parentId!==b.parentId)) continue
      if(!matchesPrefix(candidate,child?log:parent,edge.index)) { result.skipped++; continue }
      const group=child?'children':edge.requestId===b.requestId?'same':'different'
      const mark=targets && bookmark(id,candidate)
      stamps.push({source,stamp,group,mark,item:{id,title:candidate.title,point:edge.inherited,
        added:edge.added,short:labels.get(id),time:Number(stamp.split(':')[3])}})
    } catch { result.skipped++ }
  }
  for(const {source,stamp,group,mark,item} of stamps) {
    if(await stable(source).catch(()=>null)===stamp) {
      result[group].push(item)
      targets?.set(item.id,{...mark,group,point:item.point})
    } else result.skipped++
  }
  if(await stable(file)!==log.previewStamp || (parent && await stable(parentFile)!==parentStamp))
    throw Error(changed)
  for(const list of [result.children,result.same,result.different])
    list.sort((a,b)=>a.point-b.point || a.id.localeCompare(b.id))
  return result
}

module.exports={readPreview,identify,related,inLibrary,usageCollector,bookmark,destination}
