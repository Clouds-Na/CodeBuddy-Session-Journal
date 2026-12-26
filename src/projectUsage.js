'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const readline=require('node:readline')
const {projectName,fold}=require('./auto')
const {identity}=require('./state')
const {fields,sum}=require('./journal')

const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
const valid=id=>typeof id==='string' && id.trim().length>0
const changed='扫描期间会话发生变化，请等写入结束后刷新。'

function callIndex() {
  const entries=new Map()
  let raw=0,missing=0
  function add({key,usage}) {
    raw++
    if(!key) {missing++;return}
    const prev=entries.get(key)
    if(!prev) entries.set(key,{usage,copies:1})
    else {
      prev.copies++
      // A conflicting key stays excluded, even if a later copy agrees.
      if(prev.usage && fields.some(k=>prev.usage[k]!==usage[k])) prev.usage=null
    }
  }
  function result() {
    const calls=[]
    let conflicts=0,excluded=0,duplicates=0,duplicateTokens=0
    for(const {usage,copies} of entries.values()) {
      if(!usage) {conflicts++;excluded+=copies;continue}
      calls.push(usage)
      duplicates+=copies-1
      if(copies>1 && duplicateTokens!=null) {
        if(usage.total_tokens==null) duplicateTokens=null
        else duplicateTokens+=usage.total_tokens*(copies-1)
      }
    }
    const usage=sum(calls)
    return {raw,missing,unique:calls.length,duplicates,duplicateTokens,conflicts,excluded,usage}
  }
  return {add,result}
}

// Keep each file separate until ownership, parsing and stability checks pass.
async function readFile(file,root,stop) {
  const before=await fs.lstat(file)
  if(!before.isFile()) return {skip:'unsafe'}
  if(!before.size) return {empty:true,stamp:stamp(before)}
  const handle=await fs.open(file,'r')
  const calls=[],requests=new Set(),measured=new Set(),parents=new Set()
  let owner=false,unidentified=false
  try {
    if(stamp(await handle.stat())!==stamp(before)) return {skip:'changing'}
    const stream=handle.createReadStream({encoding:'utf8',autoClose:false})
    const lines=readline.createInterface({input:stream,crlfDelay:Infinity})
    try {
      for await(const line of lines) {
        if(stop()) return
        if(!line.trim()) continue
        let r
        try {r=JSON.parse(line.replace(/^\uFEFF/,''))} catch {return {skip:'invalid'}}
        if(!r || typeof r!=='object' || Array.isArray(r)) return {skip:'invalid'}
        if(r.cwd) {
          if(!valid(r.cwd) || !path.isAbsolute(r.cwd) || fold(path.resolve(r.cwd))!==root)
            return {skip:'ownership'}
          owner=true
        }
        if(r.type==='session-meta' && valid(r.meta?.forkedFrom)) parents.add(r.meta.forkedFrom)
        if(r.type!=='message' && r.type!=='function_call') continue
        const {conversationRequestId:q,messageId:m,rawUsage:u}=r.providerData||{}
        if(r.role==='user') {
          if(valid(q)) requests.add(q)
          else unidentified=true
        }
        if(!u) continue
        if(valid(q)) measured.add(q)
        const key=valid(q)&&valid(m)?JSON.stringify([q,m]):null
        const usage={}
        for(const field of fields) usage[field]=Number.isFinite(u[field])&&u[field]>=0?u[field]:null
        calls.push({key,usage})
      }
    } finally {lines.close();stream.destroy()}
  } finally {await handle.close()}
  if(!owner) return {skip:'ownership'}
  if(stamp(await fs.lstat(file))!==stamp(before)) return {skip:'changing'}
  const incomplete=unidentified || !calls.length || [...requests].some(q=>!measured.has(q))
  return {calls,stamp:stamp(before),incomplete,parents}
}

async function list(dir) {
  return (await fs.readdir(dir)).filter(n=>n.endsWith('.jsonl')).sort()
}

async function scanProject({root,library,cancelled=()=>false,progress=()=>{}}) {
  const dir=path.join(library,projectName(root))
  const generation=await identity(dir)
  if(!generation) throw Error('本机会话库中尚未找到这个项目，请先完成一轮对话。')
  const names=await list(dir),index=callIndex(),accepted=new Set(),parents=new Set()
  const stamps=new Map(),skips={ownership:0,invalid:0,changing:0,unsafe:0,unreadable:0}
  let empty=0,incomplete=0
  for(const name of names) {
    if(cancelled()) return
    const file=path.join(dir,name)
    const data=await readFile(file,fold(path.resolve(root)),cancelled).catch(()=>({skip:'unreadable'}))
    if(!data || cancelled()) return
    if(data.skip) skips[data.skip]++
    else {
      stamps.set(file,data.stamp)
      if(data.empty) empty++
      else {
        accepted.add(name.slice(0,-6))
        if(data.incomplete) incomplete++
        for(const id of data.parents) parents.add(id)
        for(const call of data.calls) index.add(call)
      }
    }
    progress(names.length)
  }
  // Never publish a stale count if a previously accepted file changed.
  for(const [file,prior] of stamps) {
    if(cancelled()) return
    const now=await fs.lstat(file).catch(()=>null)
    if(!now || stamp(now)!==prior) throw Error(changed)
  }
  if(await identity(dir)!==generation || JSON.stringify(names)!==JSON.stringify(await list(dir))) throw Error(changed)
  if(cancelled()) return
  const missingParents=[...parents].filter(id=>!accepted.has(id)).length
  return {...index.result(),files:names.length,accepted:accepted.size,empty,skips,incomplete,missingParents,time:Date.now()}
}

module.exports={scanProject}
