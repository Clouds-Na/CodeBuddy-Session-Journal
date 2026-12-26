'use strict'

// Use the same boundaries for automated logs, preview labels and partial exports.
function numberMessages(messages,previous=0) {
  let turn=previous
  return messages.map(message=>{
    const first=!turn || message.role==='user'
    if(first) turn++
    return {turn,first,message}
  })
}

// Local heuristic for the final Markdown, not the model's tokenizer or billing.
function estimate(text) {
  let quarters=0,characters=0
  for(const c of text) {
    characters++
    const n=c.codePointAt(0)
    if(n>0xffff) quarters+=8
    else if(n>127) quarters+=4
    else if(/[a-zA-Z0-9 \t]/.test(c)) quarters++
    else quarters+=4
  }
  return {characters,tokens:Math.ceil(quarters/4)}
}

function select(log,rows,options) {
  const total=rows.at(-1)?.turn||0
  if(!total) throw Error('当前会话没有可导出的消息。')
  const {mode,role,from,to,count}=options||{}
  if(!['both','user','assistant'].includes(role)) throw Error('请选择导出角色。')
  const positive=n=>Number.isSafeInteger(n)&&n>0
  let start=1,end=total
  if(mode==='last') {
    if(!positive(count)) throw Error('最近轮数必须是正整数。')
    start=Math.max(1,total-count+1)
  } else if(mode==='range') {
    if(!positive(from)||!positive(to)||from>to||to>total)
      throw Error('请输入 1 到 '+total+' 之间的整数，起始轮不能大于结束轮。')
    start=from;end=to
  } else if(mode!=='all') throw Error('请选择导出范围。')

  const selected=rows.filter(r=>r.turn>=start && r.turn<=end &&
    (role==='both'||r.message.role===role))
  if(!selected.length) throw Error('所选范围内没有该角色的发言，请调整范围或角色。')
  const name={both:'会话记录',user:'用户发言记录',assistant:'AI 回复记录'}[role]
  const parts=['# '+name]
  const notices=[]
  if(log.invalid || log.unknown) notices.push('原始记录存在解析异常，轮号仅对应可读取的消息。')
  if(start===1 && rows[0].message.role==='assistant')
    notices.push('原始记录从 AI 回复开始，开头可能不完整。')
  if(end===total && rows.at(-1).message.role==='user')
    notices.push('最后一轮尚未见到 AI 回复。')
  if(selected.some(r=>r.message.body.includes('[非文本内容未导出]')))
    notices.push('非文本内容仅保留占位说明。')
  for(const notice of notices) parts.push('> '+notice)
  let turns=0,last=0
  for(const {turn,message} of selected) {
    if(last!==turn) {
      parts.push('## 第 '+turn+' 轮')
      turns++;last=turn
    }
    if(role==='both') parts.push(message.role==='user'?'### 用户':'### AI')
    parts.push(message.body)
  }
  const body=parts.join('\n\n')+'\n'
  return {body,summary:{start,end,turns,messages:selected.length,notices,...estimate(body)}}
}

module.exports={numberMessages,estimate,select}
