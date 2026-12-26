'use strict'
const fs = require('node:fs/promises')
const {createHash} = require('node:crypto')
const {sum} = require('./journal')
const hash = data=>createHash('sha256').update(data).digest('hex')
const stamp = s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
const windowSize = 512

// All offsets refer to bytes, including the UTF-8 summary block.
async function range(file,start,length) {
  const handle=await fs.open(file,'r')
  try {
    const buffer=Buffer.alloc(length)
    let pos=0
    while(pos<length) {
      const {bytesRead}=await handle.read(buffer,pos,length-pos,start+pos)
      if (!bytesRead) throw Error('文件在读取期间发生变化，请重试。')
      pos+=bytesRead
    }
    return buffer
  } finally {await handle.close()}
}

async function edge(file,end,min=0) {
  const len=Math.min(end-min,windowSize)
  return hash(await range(file,end-len,len))
}

async function checkpoint(file,stat,log,prev) {
  const count=(prev?.count||0)+log.count
  const usage=!prev?.count ? log.usage : !log.count ? prev.usage : sum([prev.usage,log.usage])
  return {
    version:1,offset:stat.size,sourceId:stat.dev+':'+stat.ino,
    edge:await edge(file,stat.size),
    turns:(prev?.turns||0)+log.messages.filter(m=>m.role==='user').length,
    requests:(prev?.requests||0)+log.rounds.length,count,usage,
    partial:Boolean(prev?.partial || log.partial),recent:log.recent
  }
}

async function outputs(files) {
  return Promise.all(files.map(async file=>{
    const s=await fs.lstat(file)
    if (!s.isFile()) throw Error('日志路径已变化：'+file)
    return {stamp:stamp(s),size:s.size}
  }))
}

async function canResume(file,stat,old,files) {
  const c=old?.cursor
  if (old?.summaryOffset==null || !c || c.version!==1 || old.pending || stat.size<=c.offset ||
      c.sourceId!==stat.dev+':'+stat.ino) return false
  if (await edge(file,c.offset)!==c.edge) return false
  try {
    const current=await outputs(files)
    return current.every((s,i)=>s.stamp===old.outputs[i].stamp)
  } catch(e) {if(e.code==='ENOENT') return false; throw e}
}

// Before either file changes, record exactly which tail writes are expected.
// After an interruption only accept the old or fully written tail. Otherwise
// preserve the file for inspection rather than guessing at a partial write.
async function matches(file,old,i) {
  const s=await fs.lstat(file)
  if (!s.isFile()) return false
  if (old.outputs?.[i].stamp===stamp(s)) return true
  if (i===0 && old.repairDigest && hash(await fs.readFile(file))===old.repairDigest) return true
  if (old.digests?.[i] && hash(await fs.readFile(file))===old.digests[i]) return true
  const plan=old.pending?.[i]
  if (!plan || s.size!==plan.start+plan.bytes) return false
  let floor=0
  if(plan.head) {
    const {offset,length,prior,digest}=plan.head
    floor=offset+length
    if(floor>plan.start || length>4096) return false
    const current=hash(await range(file,offset,length))
    if(current!==prior && current!==digest) return false
  }
  return await edge(file,plan.start,floor)===plan.prefix &&
    hash(await range(file,plan.start,plan.bytes))===plan.digest
}

async function writeAt(handle,buffer,start) {
  let pos=0
  while(pos<buffer.length) {
    const {bytesWritten}=await handle.write(buffer,pos,buffer.length-pos,start+pos)
    if (!bytesWritten) throw Error('文件写入未完成')
    pos+=bytesWritten
  }
}

async function append(files,key,state,old,next,pieces,previousSummary,newSummary) {
  const buffers=pieces.map(text=>Buffer.from(text))
  const block=Buffer.from(newSummary)
  const head={offset:old.summaryOffset,length:block.length,prior:hash(previousSummary),digest:hash(block)}
  if(head.offset+head.length>old.outputs[1].size || Buffer.byteLength(previousSummary)!==block.length)
    throw Error('汇总区长度异常，已停止写入。')
  const pending=await Promise.all(files.map(async(file,i)=>{
    const start=old.outputs[i].size
    const plan={start,bytes:buffers[i].length,digest:hash(buffers[i]),
      prefix:await edge(file,start,i?head.offset+head.length:0)}
    if(i) plan.head=head
    return plan
  }))
  await state.update(key,{...old,pending})
  for (const [i,file] of files.entries()) {
    if (!buffers[i].length) continue
    const handle=await fs.open(file,'r+')
    try {
      if (stamp(await handle.stat())!==old.outputs[i].stamp) throw Error('文件已被手动修改：'+file)
      await writeAt(handle,buffers[i],pending[i].start)
      if (i) await writeAt(handle,block,head.offset)
      await handle.sync()
    } finally {await handle.close()}
  }
  await state.update(key,{...next,outputs:await outputs(files)})
}

module.exports={edge,checkpoint,canResume,append,outputs,matches}
