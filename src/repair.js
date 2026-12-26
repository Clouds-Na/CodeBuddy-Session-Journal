'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const {identity,store,exclusive,hide}=require('./state')
const {inspect,signature}=require('./check')
const {outputs}=require('./increment')
const {fold}=require('./auto')
const hash=s=>createHash('sha256').update(s).digest('hex')
const changed='文件或续写进度已变化，请重新检查后再修复。'

async function saveCopy(file,text,root) {
  const dir=await fs.realpath(path.dirname(file))
  const relative=path.relative(fold(await fs.realpath(path.join(root,'会话日志'))),fold(dir))
  if (!relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0]!=='..'))
    throw Error('请选择「会话日志」目录之外的位置。')
  if (path.extname(file).toLowerCase()!=='.md') throw Error('请选择 Markdown 文件。')
  await fs.writeFile(file,text,{flag:'wx',mode:0o600}).catch(e=>{
    if(e.code==='EEXIST') throw Error('文件已存在，请换一个新文件名。')
    throw e
  })
}

async function backupDir(root,key) {
  const base=path.join(root,'会话日志','.backup')
  const dir=path.join(base,key)
  for (const folder of [base,dir]) {
    if (!await identity(folder)) await fs.mkdir(folder,{mode:0o700})
    if (!await identity(folder)) throw Error('备份目录不可用。')
  }
  await hide(base)
  return dir
}
async function rotate(dir) {
  const files=(await fs.readdir(dir,{withFileTypes:true})).filter(e=>e.isFile() &&
    /^\d{13}-[a-f0-9-]{36}\.md$/.test(e.name)).map(e=>e.name).sort()
  for (const f of files.slice(0,-3)) await fs.unlink(path.join(dir,f))
}
async function durable(file,bytes) {
  const handle=await fs.open(file,'wx',0o600)
  try {await handle.writeFile(bytes);await handle.sync()} finally {await handle.close()}
}
async function verify(s,dirty,bodyStamp=s.mdStamp) {
  if(dirty() || !await identity(path.dirname(s.file)) || !await identity(path.dirname(s.table)) ||
     await signature(s.source)!==s.sourceStamp || await signature(s.local)!==s.before ||
     await signature(s.table)!==s.tableStamp || await signature(s.file)!==bodyStamp) throw Error(changed)
}

async function repair(options,report,confirm) {
  const s=report.snapshot
  if (!s || report.blocked || report.status!=='有差异') throw Error('当前报告不能用于原位修复。')
  const dirty=()=>!!options.dirty?.() || !!options.tableDirty?.(s.table)
  const {root,file,key}=s
  if (root!==options.root || file!==options.file) throw Error(changed)
  if (!await confirm(path.basename(file))) return
  return exclusive(key,async()=>{
    const state=await store(root)
    const fresh=await inspect(options)
    if (fresh.blocked || fresh.snapshot?.key!==key || fresh.snapshot.actual!==s.actual ||
        fresh.snapshot.expected!==s.expected) throw Error(changed)
    await verify(s,dirty)
    const original=await fs.readFile(file)
    if(original.toString('utf8')!==s.actual) throw Error(changed)
    const folder=await backupDir(root,key)
    const backup=path.join(folder,Date.now()+'-'+randomUUID()+'.md')
    const tmp=file+'.'+randomUUID()+'.tmp'
    let replaced=false,committed=false,prepared=false
    let guard=s
    try {
      await durable(backup,original)
      if (!(await fs.readFile(backup)).equals(original)) throw Error('备份校验失败，已停止修复。')
      await durable(tmp,s.expected)
      await state.guard()
      await verify(s,dirty)
      // Keep an approved digest across an IDE exit between replacement and state commit.
      await state.update(key,{...s.data,repairDigest:hash(s.expected)})
      prepared=true
      guard={...s,before:await signature(s.local)}
      await verify(guard,dirty)
      await fs.rename(tmp,file)
      replaced=true
      const stamps=await outputs([file,s.table])
      if (await fs.readFile(file,'utf8')!==s.expected) throw Error(changed)
      await verify(guard,dirty,stamps[0].stamp)
      // The source cursor and all usage counters stay exactly where they were.
      const updated={...s.data,outputs:stamps,digests:[hash(s.expected),hash(await fs.readFile(s.table))]}
      await verify(guard,dirty,stamps[0].stamp)
      delete updated.repairDigest
      await state.update(key,updated)
      committed=true
    } catch(e) {
      if(replaced && !committed) {
        try {
          await state.guard()
          if(dirty() || await fs.readFile(file,'utf8')!==s.expected) throw Error(changed)
          await durable(tmp,original)
          await fs.rename(tmp,file)
        } catch {
          throw Error('修复中断，无法安全回退。已保留原件备份 '+backup)
        }
        e=Error('修复中断，已恢复原文件。备份位于 '+backup)
      }
      if(prepared && await signature(s.local).catch(()=>null)===guard.before) {
        await state.update(key,s.data).catch(()=>{})
      }
      throw e
    } finally {await fs.rm(tmp,{force:true})}
    let warning=''
    try {await rotate(folder)} catch {warning='旧备份未能清理，请检查备份目录。'}
    const result=await inspect(options)
    return {result,backup,warning}
  })
}

module.exports={repair,saveCopy}
