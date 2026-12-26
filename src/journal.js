'use strict'
const fs = require('node:fs')
const readline = require('node:readline')

const fields = ['total_tokens','prompt_tokens','completion_tokens','prompt_cache_hit_tokens',
  'prompt_cache_miss_tokens','prompt_cache_write_tokens','completion_thinking_tokens','credit']

// CodeBuddy prefixes user input with complete reminder blocks. Leave quoted
// examples and incomplete tags alone, and keep any prompt after the closing tag.
function stripContext(text) {
  const start = /^\s*<system-reminder(?:\s+[^<>]*)?>/i
  const end = /<\/system-reminder>/i
  let rest=text
  for (;;) {
    const prefix=start.exec(rest)
    if (!prefix) break
    const after=rest.slice(prefix[0].length)
    const close=end.exec(after)
    if (!close) break
    const tail=after.slice(close.index+close[0].length)
    if (tail.trim() && !/\bdata-role\s*=/.test(prefix[0]) && !start.test(tail)) break
    rest=tail.replace(/^(?:[ \t]*\r?\n)+/,'')
  }
  return rest
}

function extract(row) {
  const role = row.role
  const parts = Array.isArray(row.content) ? row.content : [row.content]
  const lines = []
  for (const part of parts) {
    const value = typeof part === 'string' ? part : part?.text
    if (typeof value !== 'string' || !['text',role === 'user' ? 'input_text':'output_text',undefined].includes(part?.type)) {
      lines.push('[非文本内容未导出]')
      continue
    }
    const text = role === 'user' ? stripContext(value) : value
    if (text.length) lines.push(text)
  }
  return lines.join('\n\n')
}

async function parse(stream, recent={},onUsage) {
  const messages = [], groups = new Map(), seen = new Set(recent.ids), seenUsage = new Set(recent.usageIds)
  const forkMarkers = []
  let title, customTitle, cwd
  let invalid = 0, unknown = 0, unmatched = 0
  const input = readline.createInterface({input:stream,crlfDelay:Infinity})
  for await (const line of input) {
    if (!line.trim()) continue
    let r
    try { r = JSON.parse(line.replace(/^\uFEFF/,'')) } catch { invalid++; continue }
    if (!r || typeof r !== 'object') { invalid++; continue }
    if (!cwd && typeof r.cwd === 'string' && r.cwd) cwd = r.cwd
    // Record a boundary in visible messages, not JSONL lines or model calls.
    if (r.type==='session-meta' && r.meta && Object.hasOwn(r.meta,'forkedFrom')) {
      forkMarkers.push({parentId:r.meta.forkedFrom,index:messages.length})
    }
    // Title events can reuse the same ID across edits. Process before deduplication.
    if (r.type === 'custom-title') {
      const manual = r.customTitle ?? r.title ?? r.data?.customTitle ?? r.data?.title
      if (typeof manual === 'string') customTitle = manual.trim()
      continue
    }
    if (r.type === 'ai-title') {
      const value = [r.title,r.aiTitle,r.content,r.text,r.data?.title,r.message?.title].find(v=>typeof v==='string' && v.trim())
      if (value) title = value.trim()
      continue
    }
    // Inspect duplicate usage before the normal event and message filters.
    if (onUsage && r.providerData?.rawUsage && (r.type==='message'||r.type==='function_call'))
      onUsage(r.providerData)
    if (r.id && seen.has(r.id)) continue
    if (r.id) seen.add(r.id)
    const d = r.providerData || {}, key = d.conversationRequestId
    if (r.type === 'message') {
      if (['user','assistant'].includes(r.role)) {
        const body = extract(r)
        if (body.trim()) messages.push({role:r.role,body,key})
        if (!key) unmatched++
      } else if (r.role !== 'system') unknown++
    }
    if (!['message','function_call'].includes(r.type)) continue
    if (!key) { if (d.rawUsage) unmatched++; continue }
    if (!groups.has(key)) groups.set(key,{calls:[],answered:false})
    const group = groups.get(key)
    if (r.role === 'assistant') group.answered = true
    if (d.rawUsage) {
      const id = JSON.stringify([key,d.messageId])
      if (d.messageId && seenUsage.has(id)) continue
      seenUsage.add(id)
      group.calls.push(d.rawUsage)
    }
  }
  const warnings = []
  if (invalid) warnings.push('未能解析 '+invalid+' 行，文件可能仍在写入，请刷新核对。')
  if (unknown) warnings.push('存在未识别的消息角色，请核对原始记录。')
  if (messages.at(-1)?.role === 'user') warnings.push('最后一条用户消息尚未见到回复。')
  if (messages.some(m=>m.body.includes('[非文本内容未导出]'))) warnings.push('含非文本内容，仅保留占位说明。')
  const rounds = [...groups.values()]
  const calls = rounds.flatMap(g=>g.calls)
  const recentKeys = new Set(recent.keys)
  const keys = [...groups.keys()]
  return {messages,forkMarkers,warnings,unknown,hasTitleEvent:title!==undefined || customTitle!==undefined,
    overlap:keys.some(k=>recentKeys.has(k)),
    recent:{ids:[...seen].slice(-128),usageIds:[...seenUsage].slice(-128),
      keys:[...recentKeys,...keys].slice(-64)},usage:sum(calls),title:customTitle || title,cwd,invalid,count:calls.length,
    partial:Boolean(unmatched || invalid || rounds.some(g=>!g.calls.length || !g.answered)),
    rounds:rounds.map(g=>sum(g.calls))}
}

function sum(calls) {
  const usage = {}
  for (const field of fields) {
    usage[field] = calls.length && calls.every(c=>Number.isFinite(c[field]))
      ? Number(calls.reduce((s,c)=>s+c[field],0).toFixed(8)) : null
  }
  return usage
}

function markdown(log) {
  const parts = ['# CodeBuddy 会话记录',...log.warnings.map(w=>'> '+w)]
  for (const m of log.messages) parts.push('## '+(m.role==='user'?'用户':'AI'),m.body)
  return parts.join('\n\n')+'\n'
}

function read(file,start=0,recent,onUsage) {
  return parse(fs.createReadStream(file,{encoding:'utf8',start}),recent,onUsage)
}
module.exports = {read,parse,markdown,sum,fields}
