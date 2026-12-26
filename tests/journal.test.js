const test=require('node:test')
const assert=require('node:assert/strict')
const {Readable}=require('node:stream')
const {parse,markdown,read}=require('../src/journal')
const render=require('../src/view')
const run=(...rows)=>parse(Readable.from([rows.map(r=>typeof r==='string'?r:JSON.stringify(r)).join('\n')]))
const user={type:'message',role:'user',content:[{type:'input_text',text:'<system-reminder>private</system-reminder>'},{type:'input_text',text:'提问 <script>alert(1)</script>'}]}
test('保留原文、重复提问和代码，排除系统提醒与工具结果',async()=>{
 const code='\x60\x60\x60js\n  foo()\n\x60\x60\x60'
 const log=await run(user,{type:'function_call_result',content:'secret'},{type:'message',role:'assistant',content:[{type:'output_text',text:code}]},user)
 assert.deepEqual(log.messages.map(m=>m.body),[user.content[1].text,code,user.content[1].text])
 assert.ok(markdown(log).includes(code))
 assert.ok(!render(log,'<script>').includes('<script>'))
 assert.equal(log.usage.credit,null)
})
test('示例用量跨调用合计，与截图一致',async()=>{
 const log=await read('examples/demo.jsonl')
 assert.equal(log.messages.length,4)
 assert.equal(log.usage.total_tokens,912317)
 assert.equal(log.usage.credit,11.52)
 assert.equal(log.usage.prompt_cache_hit_tokens,618496)
 assert.equal(log.usage.completion_thinking_tokens,2462)
 assert.ok(render(log,'示例').includes('68.1%'))
 assert.ok(!markdown(log).includes('11.52'))
})
test('截断、附件和缺失字段有提示',async()=>{
 const l=await run({...user,content:[{type:'image'}]},'{"unfinished"')
 assert.equal(l.warnings.length,3)
 assert.ok(l.partial)
})
test('同一调用只统计一次，零积分有效',async()=>{
 const r={type:'function_call',providerData:{conversationRequestId:'a',messageId:'b',rawUsage:{credit:0}}}
 const l=await run(r,r)
 assert.equal(l.count,1)
 assert.equal(l.usage.credit,0)
 assert.equal(l.usage.total_tokens,null)
})

test('模拟编辑器打开、复制、导出与刷新',async t=>{
 const fs=require('node:fs')
 const vm=require('node:vm')
 const local=require('node:module').createRequire(require.resolve('../src/extension'))
 let open,action,clip,saved
 let reply
 const webview={onDidReceiveMessage(fn){action=fn},postMessage(m){reply=m}}
 const errors=[]
 const vscode={
   StatusBarAlignment:{Right:1},ViewColumn:{Active:1},
   commands:{registerCommand(id,fn){if(id==='journal.open') open=fn}},
   window:{
     createStatusBarItem:()=>({show(){}}),
     showQuickPick:async opts=>opts[1],
     showOpenDialog:async()=>[{fsPath:'examples/demo.jsonl'}],
     createWebviewPanel:()=>({webview}),
     showSaveDialog:async()=>({path:'demo.md'}),
     showInformationMessage(){},showErrorMessage:m=>errors.push(m)
   },
   env:{clipboard:{writeText:t=>{clip=t}}},
   workspace:{isTrusted:false,registerTextDocumentContentProvider(){},onDidCloseTextDocument(){},onDidChangeWorkspaceFolders(){},onDidChangeConfiguration(){},fs:{writeFile:(uri,t)=>{saved=t.toString()}}}
 }
 const exports={}
 vm.runInNewContext(fs.readFileSync('src/extension.js','utf8'),{exports,Buffer,require:id=>id==='vscode'?vscode:local(id)})
 exports.activate({subscriptions:[]})
 await open()
 assert.ok(webview.html.includes('912,317'))
 await action('copy')
 await action('save')
 assert.equal(clip,fs.readFileSync('examples/会话示例.md','utf8'))
 assert.equal(saved,clip)
 const options={mode:'range',from:2,to:2,role:'user'}
 const send=(type,opts=options)=>action({type,revision:1,seq:3,options:opts})
 await send('estimate')
 assert.equal(reply.summary.messages,1)
 assert.equal(reply.seq,3)
 await send('copySelection')
 assert.match(clip,/第 2 轮/)
 assert.doesNotMatch(clip,/第 1 轮|好的，从/)
 assert.equal(reply.summary.characters,[...clip].length)
 const tmp=fs.mkdtempSync(pathAuto.join(__dirname,'case-'))
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
 const output=pathAuto.join(tmp,'选段.md')
 vscode.window.showSaveDialog=async()=>({scheme:'file',fsPath:output})
 await send('saveSelection')
 assert.equal(fs.readFileSync(output,'utf8'),clip)
 await send('saveSelection')
 assert.match(errors.pop(),/已存在/)
 const current=clip
 await send('copySelection',{...options,from:3})
 assert.equal(current,clip)
 assert.match(errors.pop(),/整数/)
 await send('users')
 assert.match(clip,/第 1 轮[\s\S]*第 2 轮/)
 assert.doesNotMatch(clip,/好的，从/)
 const original=clip
 await action('refresh')
 await send('copySelection')
 assert.equal(clip,original)
 assert.ok(webview.html.includes('第 4 章'))
 assert.deepEqual(errors,[])
})

const fsAuto = require('node:fs/promises')
const pathAuto = require('node:path')
const {monitor,titleOf}=require('../src/auto')
async function fixture(t) {
  const fs=fsAuto,p=pathAuto
  const base=await fs.mkdtemp(p.join(__dirname,'case-'))
  t.after(()=>fs.rm(base,{recursive:true,force:true}))
  const root=p.join(base,'测试项目'), library=p.join(base,'projects')
  const source=p.join(library,root.replace(/[:\\/]+/g,'-'))
  await fs.mkdir(root)
  await fs.mkdir(source,{recursive:true})
  const errors=[]
  const scan=monitor({root,library,since:0,onError:e=>errors.push(e.message)})
  async function append(id,...rows) {
    await fs.appendFile(p.join(source,id+'.jsonl'),rows.map(r=>JSON.stringify({cwd:root,...r})).join('\n')+'\n')
    await scan();await scan()
  }
  const logs=p.join(root,'会话日志','日志')
  const stats=p.join(root,'会话日志','Token消费记录')
  return {root,library,logs,stats,errors,append,scan,source}
}
const ask={type:'message',role:'user',content:'第一问'}
const answer={type:'message',role:'assistant',content:'第一答'}
const title={type:'ai-title',title:'读书笔记'}
test('自动记录：等回复、更新同一文件、晚到标题、同名不覆盖',async t=>{
  const {logs,stats,errors,append,scan}=await fixture(t)
  await append('a',ask)
  await assert.rejects(fsAuto.stat(logs),{code:'ENOENT'})
  await append('a',answer)
  assert.deepEqual(await fsAuto.readdir(logs),['第一问.md'])
  await append('a',title)
  await append('a',{...ask,content:'第二问'},{...answer,content:'第二答'})
  await scan()
  for(const dir of [logs,stats]) assert.deepEqual(await fsAuto.readdir(dir),['读书笔记.md'])
  const body=await fsAuto.readFile(pathAuto.join(logs,'读书笔记.md'),'utf8')
  assert.equal(body.split('第一答').length,2)
  assert.match(body,/第 2 轮[\s\S]+第二问[\s\S]+第二答/)
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/未知/)
  await append('b',title,ask,answer)
  assert.equal((await fsAuto.readdir(logs)).length,2)
  assert.deepEqual(errors,[])
})
test('自动记录：跳过其他项目，不覆盖手改和截断前的日志',async t=>{
  const {logs,errors,append,scan,source}=await fixture(t)
  await append('wrong',{...ask,cwd:'other'},answer)
  await assert.rejects(fsAuto.stat(logs),{code:'ENOENT'})
  await append('a',title,ask,answer)
  const file=pathAuto.join(logs,'读书笔记.md')
  await fsAuto.appendFile(file,'手写批注')
  await append('a',ask,answer)
  assert.match(await fsAuto.readFile(file,'utf8'),/手写批注$/)
  assert.match(errors[0],/手动修改/)
  await fsAuto.appendFile(pathAuto.join(source,'a.jsonl'),'{')
  await scan();await scan()
  assert.match(errors[1],/未解析/)
})
test('自动记录：启动不批量导出旧会话，续聊后导出完整对话和用量',async t=>{
  const {source,logs,stats,root,library}=await fixture(t)
  const file=pathAuto.join(source,'old.jsonl')
  await fsAuto.copyFile('examples/demo.jsonl',file)
  await fsAuto.utimes(file,1,1)
  const scan=monitor({root,library,onError:e=>{throw e}})
  await scan();await scan()
  await assert.rejects(fsAuto.stat(logs),{code:'ENOENT'})
  await fsAuto.appendFile(file,'\n'+JSON.stringify(title)+'\n')
  await scan();await scan()
  await assert.rejects(fsAuto.stat(logs),{code:'ENOENT'})
  await fsAuto.appendFile(file,serialize([ask,answer]))
  await scan();await scan()
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/912317.*11.52.*68.1%/)
  assert.match(await fsAuto.readFile(pathAuto.join(logs,'读书笔记.md'),'utf8'),/第 2 轮/)
  assert.equal(titleOf({title:'CON'}),'_CON')
})

test('过滤环境和沙箱提醒，保留混排的提问、引用及 AI 原文',async()=>{
  const env='<system-reminder data-role="user-context">\n<env>private</env>\n</system-reminder>'
  const box='<system-reminder data-role="sandbox-context">sandbox</system-reminder>'
  const text='  原样保留\n请解释 '+env
  for (const content of [[env,box,text],[env+'\n\n'+box+'\n\n'+text]]) {
    const log=await run({...ask,content},{...answer,content:env})
    assert.deepEqual(log.messages.map(m=>m.body),[text,env])
  }
})
test('重新启动后更新已管理日志，不导出未管理的历史',async t=>{
  const {root,library,logs,append,source}=await fixture(t)
  await append('old',title,ask,answer)
  const file=pathAuto.join(source,'old.jsonl')
  await fsAuto.appendFile(file,JSON.stringify({...answer,content:'补充回复'})+'\n')
  await fsAuto.utimes(file,1,1)
  const scan=monitor({root,library,onError:e=>{throw e}})
  await scan();await scan()
  assert.match(await fsAuto.readFile(pathAuto.join(logs,'读书笔记.md'),'utf8'),/补充回复/)
})

test('手动改名：同 ID 多次重命名优先于自动标题，两份文件和一级标题同步',async t=>{
  const {logs,stats,append,errors}=await fixture(t)
  await append('a',title,ask,answer)
  const manual={type:'custom-title',id:'a-custom-title',customTitle:'第一次改名'}
  await append('a',manual)
  await append('a',{...manual,customTitle:'最终标题'},{type:'ai-title',aiTitle:'较晚的自动标题'})
  for(const folder of [logs,stats]) {
    assert.deepEqual(await fsAuto.readdir(folder),['最终标题.md'])
    assert.match(await fsAuto.readFile(pathAuto.join(folder,'最终标题.md'),'utf8'),/^# 最终标题/)
  }
  await append('a',{...manual,customTitle:''})
  assert.deepEqual(await fsAuto.readdir(logs),['较晚的自动标题.md'])
  assert.deepEqual(errors,[])
})
test('改名遇到同名文件或手改日志时保留原内容',async t=>{
  const {logs,stats,append,errors}=await fixture(t)
  await append('a',title,ask,answer)
  await fsAuto.writeFile(pathAuto.join(logs,'新标题.md'),'私人笔记')
  await append('a',{type:'custom-title',customTitle:'新标题'})
  assert.equal(await fsAuto.readFile(pathAuto.join(logs,'新标题.md'),'utf8'),'私人笔记')
  assert.deepEqual(await fsAuto.readdir(stats),['新标题 (2).md'])
  await fsAuto.appendFile(pathAuto.join(logs,'新标题 (2).md'),'批注')
  await append('a',{type:'custom-title',customTitle:'另一个名字'})
  assert.match(errors[0],/手动修改/)
  assert.deepEqual(await fsAuto.readdir(stats),['新标题 (2).md'])
})

function turn(n) {
  const providerData={conversationRequestId:'req-'+n}
  const rawUsage={total_tokens:15,prompt_tokens:10,completion_tokens:5,
    prompt_cache_hit_tokens:6,prompt_cache_miss_tokens:4,prompt_cache_write_tokens:0,
    completion_thinking_tokens:2,credit:0.13}
  return [{...ask,id:'q'+n,content:'问题 '+n+' 🌲',providerData},
    {...answer,id:'reply'+n,content:'答复 '+n+' 你好',providerData:{...providerData,messageId:'m'+n,rawUsage}}]
}
const serialize=rows=>rows.map(row=>JSON.stringify(row)).join('\n')+'\n'

test('第 101 轮全量初始化，重启后第 102 轮只读新增记录并追加正文',async t=>{
  const {root,library,source,logs,stats,errors}=await fixture(t)
  const file=pathAuto.join(source,'history.jsonl')
  const history=serialize([title,...Array.from({length:100},(_,i)=>turn(i+1)).flat()])
  await fsAuto.writeFile(file,history)
  await fsAuto.utimes(file,1,1)
  const create=()=>monitor({root,library,onError:e=>errors.push(e.message)})
  const scan=create()
  await scan();await scan()
  await assert.rejects(fsAuto.stat(logs),{code:'ENOENT'})
  await fsAuto.appendFile(file,serialize(turn(101)))
  await scan();await scan()
  const files=[logs,stats].map(d=>pathAuto.join(d,'读书笔记.md'))
  const before=await fsAuto.readFile(files[0])
  assert.equal(before.toString().match(/^## 第 /gm).length,101)
  const offset=(await fsAuto.stat(file)).size
  const delta=serialize(turn(102))
  await fsAuto.appendFile(file,delta)
  const restart=create()
  const io={stream:0,checks:0,body:0,stats:0}
  const fs=require('node:fs')
  const original=fs.createReadStream,open=fsAuto.open
  const stream=t.mock.method(fs,'createReadStream',(f,options)=>{
    assert.equal(options.start,offset)
    const s=original(f,options)
    s.on('end',()=>{io.stream+=s.bytesRead})
    return s
  })
  const opens=t.mock.method(fsAuto,'open',async(f,...args)=>{
    const h=await open(f,...args)
    const r=h.read.bind(h),w=h.write.bind(h)
    h.read=async(...a)=>{const b=await r(...a);io.checks+=b.bytesRead;return b}
    h.write=async(...a)=>{
      if(f===files[0]) assert.equal(a[3],before.length+io.body)
      const b=await w(...a)
      io[f===files[0]?'body':'stats']+=b.bytesWritten
      return b
    }
    return h
  })
  const full=t.mock.method(fsAuto,'readFile',()=>assert.fail('不应全量读取 Markdown'))
  await restart();await restart()
  stream.mock.restore();opens.mock.restore();full.mock.restore()
  assert.deepEqual(errors,[])
  const after=await fsAuto.readFile(files[0])
  assert.deepEqual(after.subarray(0,before.length),before)
  assert.equal(io.body,after.length-before.length)
  assert.ok(io.body>0 && io.stats>0 && io.stats<400)
  assert.equal(io.stream,Buffer.byteLength(delta))
  assert.ok(io.checks<=2048)
  t.diagnostic(JSON.stringify({offset,oldBody:before.length,...io}))
  const expected=require('../src/auto').documents(await read(file),'读书笔记')
  for(const [i,f] of files.entries()) assert.equal(await fsAuto.readFile(f,'utf8'),expected[i])
})

test('增量：等待 AI，消息去重，日志丢失可重建，源文件变短保护旧日志',async t=>{
  const {logs,stats,source,scan,append,errors}=await fixture(t)
  const file=pathAuto.join(logs,'读书笔记.md')
  await append('a',title,...turn(1))
  await append('a',turn(2)[0])
  assert.doesNotMatch(await fsAuto.readFile(file,'utf8'),/问题 2/)
  await append('a',turn(2)[1])
  await append('a',...turn(2),...turn(3))
  assert.equal((await fsAuto.readFile(file,'utf8')).match(/答复 2/g).length,1)
  await fsAuto.unlink(file)
  await append('a',...turn(4))
  const body=await fsAuto.readFile(file,'utf8')
  assert.equal(body.match(/^## 第 /gm).length,4)
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/合计 \| 60 /)
  await fsAuto.writeFile(pathAuto.join(source,'a.jsonl'),serialize([title,...turn(1)]))
  await scan();await scan()
  assert.equal(await fsAuto.readFile(file,'utf8'),body)
  assert.match(errors.at(-1),/轮数变少/)
})

test('增量：正文写完但统计文件尚未写入时中断，重启补齐且不重复',async t=>{
  const {root,library,logs,stats,append,errors}=await fixture(t)
  await append('a',title,...turn(1))
  const open=fsAuto.open
  const stub=t.mock.method(fsAuto,'open',async(f,mode)=>{
    if(mode==='r+' && f.startsWith(stats)) throw Error('模拟中断')
    return open(f,mode)
  })
  await append('a',...turn(2))
  stub.mock.restore()
  assert.deepEqual(errors,['模拟中断'])
  const restart=monitor({root,library,onError:e=>{throw e}})
  await restart();await restart()
  await append('a',...turn(3))
  assert.equal((await fsAuto.readFile(pathAuto.join(logs,'读书笔记.md'),'utf8')).match(/^## 第 /gm).length,3)
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/合计 \| 45 /)
})

test('本地状态独立续写，统计表手改后两份文件均受保护',async t=>{
  const {append,logs,stats,errors,root}=await fixture(t)
  const key=require('node:crypto').createHash('sha256').update(root+'\0a.jsonl').digest('hex')
  await append('a',title,...turn(1))
  const local=pathAuto.join(root,'会话日志','.state',key+'.json')
  const {name}=JSON.parse(await fsAuto.readFile(local,'utf8'))
  await append('a',...turn(2))
  assert.equal(JSON.parse(await fsAuto.readFile(local,'utf8')).cursor.turns,2)
  await append('a',...turn(3))
  const snapshot=await fsAuto.readFile(local,'utf8')
  assert.doesNotMatch(snapshot,/答复|问题/)
  const body=pathAuto.join(logs,name+'.md')
  const usage=pathAuto.join(stats,name+'.md')
  const before=await fsAuto.readFile(body,'utf8')
  await fsAuto.appendFile(usage,'我的批注')
  await append('a',...turn(4))
  assert.match(errors.at(-1),/手动修改/)
  assert.equal(await fsAuto.readFile(body,'utf8'),before)
  assert.match(await fsAuto.readFile(usage,'utf8'),/我的批注$/)
})

test('整目录重置：重启、改名、只发提问均不重建，两个会话分别初始化',async t=>{
  const {root,library,logs,stats,append,source}=await fixture(t)
  const base=pathAuto.join(root,'会话日志'), hidden=pathAuto.join(base,'.state')
  await append('a',title,...turn(1),...turn(2),...turn(3))
  await append('b',{...title,title:'第二会话'},...turn(1))
  assert.equal((await fsAuto.readdir(hidden)).length,2)
  if(process.platform==='win32') {
    const attrs=require('node:child_process').execFileSync('attrib.exe',[hidden],{windowsHide:true})
    assert.match(attrs.toString().slice(0,16),/H/)
  }
  await fsAuto.rm(base,{recursive:true})
  const a=pathAuto.join(source,'a.jsonl')
  await fsAuto.writeFile(a,serialize([title,...turn(1)]))
  await fsAuto.utimes(a,1,1)
  const scan=monitor({root,library,onError:e=>{throw e}})
  async function tick(){await scan();await scan()}
  await tick()
  await fsAuto.appendFile(a,serialize([{type:'custom-title',customTitle:'新名称'}]))
  await tick()
  await assert.rejects(fsAuto.stat(base),{code:'ENOENT'})
  await fsAuto.appendFile(a,serialize([turn(2)[0]]))
  await tick()
  await assert.rejects(fsAuto.stat(base),{code:'ENOENT'})
  await fsAuto.appendFile(a,serialize([turn(2)[1]]))
  await tick()
  assert.deepEqual(await fsAuto.readdir(logs),['新名称.md'])
  assert.equal((await fsAuto.readdir(hidden)).length,1)
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'新名称.md'),'utf8'),/合计 \| 30 /)
  await fsAuto.appendFile(a,serialize(turn(3)))
  await tick()
  assert.equal((await fsAuto.readFile(pathAuto.join(logs,'新名称.md'),'utf8')).match(/^## 第 /gm).length,3)
  await fsAuto.appendFile(pathAuto.join(source,'b.jsonl'),serialize(turn(2)))
  await tick()
  assert.equal((await fsAuto.readFile(pathAuto.join(logs,'第二会话.md'),'utf8')).match(/^## 第 /gm).length,2)
  assert.equal((await fsAuto.readdir(hidden)).length,2)
})
test('运行中删除：旧任务不能重新创建目录，下一轮重建两个文档',async t=>{
  const {root,logs,stats,append,scan,errors}=await fixture(t)
  const base=pathAuto.join(root,'会话日志')
  await append('a',title,...turn(1))
  const prior=await require('../src/state').store(root)
  await fsAuto.rm(base,{recursive:true})
  await assert.rejects(prior.ensure(),/取消旧任务/)
  await scan();await scan()
  await append('a',{type:'custom-title',customTitle:'重新开始'})
  await assert.rejects(fsAuto.stat(base),{code:'ENOENT'})
  await append('a',...turn(2))
  for (const dir of [logs,stats]) assert.deepEqual(await fsAuto.readdir(dir),['重新开始.md'])
  assert.equal((await fsAuto.readFile(pathAuto.join(logs,'重新开始.md'),'utf8')).match(/^## 第 /gm).length,2)
  assert.deepEqual(errors,[])
})
test('仅有 Markdown 时不接管旧文件，按当前源记录新建独立副本',async t=>{
  const {root,append,logs,errors}=await fixture(t)
  await append('a',title,...turn(1))
  const original=pathAuto.join(logs,'读书笔记.md')
  const before=await fsAuto.readFile(original,'utf8')
  const folder=pathAuto.join(root,'会话日志','.state')
  const [json]=await fsAuto.readdir(folder)
  await fsAuto.unlink(pathAuto.join(folder,json))
  await append('a',...turn(2))
  assert.equal(await fsAuto.readFile(original,'utf8'),before)
  const copy=await fsAuto.readFile(pathAuto.join(logs,'读书笔记 (2).md'),'utf8')
  assert.match(copy,/问题 1[\s\S]+问题 2/)
  assert.deepEqual(errors,[])
})

test('可信工作区启动不访问 IDE 全局存储',async t=>{
  const {root}=await fixture(t)
  const context={subscriptions:[],get globalState(){throw Error('禁止访问全局存储')}}
  const ws={isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:root}}],
    getConfiguration:()=>({get:()=>true}),registerTextDocumentContentProvider(){},onDidCloseTextDocument(){},onDidChangeWorkspaceFolders(){},onDidChangeConfiguration(){}}
  require('../src/auto').start({workspace:ws},context)
  context.subscriptions.at(-1).dispose()
})

const {inspect,report,compare}=require('../src/check')
async function checkFixture(t) {
  const f=await fixture(t)
  const quoted={...ask,content:'相同提问\n'+'~~~\n## 第 42 轮\n### AI\n~~~'}
  await f.append('a',title,quoted,answer,quoted,{...answer,content:'第二答'})
  const file=pathAuto.join(f.logs,'读书笔记.md')
  const folder=pathAuto.join(f.root,'会话日志','.state')
  const local=pathAuto.join(folder,(await fsAuto.readdir(folder))[0])
  return {...f,file,local,jsonl:pathAuto.join(f.source,'a.jsonl'),check:opts=>inspect({...f,file,...opts})}
}
test('R11 一致：真实重复提问、正文含 Markdown 标题、无用量；所有文件只读',async t=>{
  const {file,stats,local,jsonl,check}=await checkFixture(t)
  const files=[file,pathAuto.join(stats,'读书笔记.md'),local,jsonl]
  const snapshot=()=>Promise.all(files.map(async f=>[(await fsAuto.stat(f)).mtimeMs,await fsAuto.readFile(f)]))
  const initial=await snapshot()
  const r=await check()
  assert.equal(r.status,'一致')
  assert.equal(r.turns,2)
  assert.deepEqual(await snapshot(),initial)
  assert.equal((await check({dirty:()=>true})).status,'无法确认')
  assert.equal((await check({file:files[1]})).status,'无法确认')
})
test('R11 检出漏轮、重复、调序、缩进变化和标题差异；仅归一换行',async t=>{
  const {file,check}=await checkFixture(t)
  const raw=await fsAuto.readFile(file,'utf8')
  const first=raw.indexOf('## 第 1 轮'),second=raw.indexOf('## 第 2 轮')
  const header=raw.slice(0,first),a=raw.slice(first,second),b=raw.slice(second)
  for(const text of [header+b,raw+a,header+b+a,raw.replace('第二答','  第二答')]) {
    await fsAuto.writeFile(file,text)
    const result=await check()
    assert.equal(result.status,'有差异')
    assert.equal(result.bodyChanged,true)
    assert.ok(result.differences[0].line>1)
    assert.equal(await fsAuto.readFile(file,'utf8'),text)
  }
  const renamed=compare(raw,raw.replace('读书笔记','新标题'))
  assert.equal(renamed.titleChanged,true)
  assert.equal(renamed.bodyChanged,false)
  assert.equal(compare(raw,raw.replaceAll('\n','\r\n')).status,'一致')
})
test('R11 无法确认：归属冲突、待提交、源记录截断、解析失败、缺失',async t=>{
  const {jsonl,local,check}=await checkFixture(t)
  const extra=pathAuto.join(pathAuto.dirname(local),'0'.repeat(64)+'.json')
  await fsAuto.copyFile(local,extra)
  assert.equal((await check()).status,'无法确认')
  await fsAuto.unlink(extra)
  const data=JSON.parse(await fsAuto.readFile(local,'utf8'))
  await fsAuto.writeFile(local,JSON.stringify({...data,pending:[]}))
  assert.equal((await check()).status,'无法确认')
  await fsAuto.writeFile(local,JSON.stringify(data))
  const raw=await fsAuto.readFile(jsonl,'utf8')
  await fsAuto.writeFile(jsonl,serialize([ask,answer]))
  assert.match((await check()).reason,/截断/)
  await fsAuto.writeFile(jsonl,raw+'{')
  assert.match((await check()).reason,/解析/)
  await fsAuto.writeFile(jsonl,raw+serialize([ask]))
  assert.match((await check()).reason,/回复/)
  await fsAuto.unlink(jsonl)
  assert.equal((await check()).status,'无法确认')
})
test('R11 检查期间发生写入，报告无法确认；展示文本禁止注入脚本',async t=>{
  const {file,check}=await checkFixture(t)
  const readFile=fsAuto.readFile
  t.mock.method(fsAuto,'readFile',async(f,...args)=>{
    const data=await readFile(f,...args)
    if(f===file) await fsAuto.appendFile(file,'并发变化')
    return data
  })
  assert.match((await check()).reason,/检查期间/)
  const html=report('<img>',compare('标题\n原文','标题\n<script>'))
  assert.ok(html.includes('&lt;script&gt;') && !html.includes('<img>') && !html.includes('<script>'))
})
test('R11 右键菜单仅匹配日志路径，命令面板回退到当前文件，仅差异报告启用操作',async t=>{
  const pkg=require('../package.json')
  const when=pkg.contributes.menus['explorer/context'][0].when
  const re=new RegExp(when.slice(when.indexOf('/')+1,when.lastIndexOf('/')),'i')
  assert.ok(re.test('D:\\项目\\会话日志\\日志\\示例.md'))
  assert.ok(re.test('/project/会话日志/日志/示例.md'))
  assert.ok(!re.test('/project/会话日志/Token消费记录/示例.md'))
  const {root,file,library}=await checkFixture(t)
  const local=require('node:module').createRequire(require.resolve('../src/extension'))
  const uri={fsPath:file,scheme:'file'},panel={webview:{onDidReceiveMessage(){}}}
  let command
  const vscode={StatusBarAlignment:{Right:1},ProgressLocation:{Notification:1},ViewColumn:{Active:1},
    commands:{registerCommand(id,fn){if(id==='journal.check') command=fn}},
    workspace:{getWorkspaceFolder:()=>({uri:{scheme:'file',fsPath:root}}),textDocuments:[],
      registerTextDocumentContentProvider(){},onDidCloseTextDocument(){},onDidChangeWorkspaceFolders(){},onDidChangeConfiguration(){}},
    window:{activeTextEditor:{document:{uri}},createStatusBarItem:()=>({show(){}}),
      withProgress:(_,run)=>run(),showErrorMessage:msg=>assert.fail(msg),
      createWebviewPanel:(_id,_name,_col,opts)=>{assert.equal(opts.enableScripts,_name.endsWith("有差异"));return panel}}}
  const exports={}
  const real=local('./check')
  require('node:vm').runInNewContext(await fsAuto.readFile('src/extension.js','utf8'),{
    exports,require:id=>id==='vscode'?vscode:id==='./check'?{...real,inspect:args=>real.inspect({...args,library})}:local(id)})
  exports.activate({subscriptions:[]})
  await command()
  assert.match(panel.webview.html,/<h1>一致/)
  await fsAuto.appendFile(file,'改动')
  await command(uri)
  assert.match(panel.webview.html,/<h1>有差异/)
})

test('R20 预览命令：自定义标签、无路径预览、跨项目同名选择、取消和右键优先级',async t=>{
  const f=await checkFixture(t)
  const g=await checkFixture(t)
  const local=require('node:module').createRequire(require.resolve('../src/extension'))
  const uri=fsPath=>({scheme:'file',fsPath})
  const folders=[f,g].map(({root},i)=>({name:'项目'+i,uri:uri(root)}))
  const group={activeTab:{label:'读书笔记.md',input:{viewType:'markdown.preview',uri:uri(f.file)}}}
  const seen=[], warnings=[]
  let command,picks=0,choose=()=>assert.fail('不应弹出列表')
  const window={
    tabGroups:{activeTabGroup:group},
    createStatusBarItem:()=>({show(){}}),withProgress:(_,run)=>run(),
    showWarningMessage:m=>warnings.push(m),showErrorMessage:m=>assert.fail(m),
    createWebviewPanel:()=>({webview:{onDidReceiveMessage(){}}}),
    showQuickPick:items=>{picks++;return choose(items)}
  }
  const workspace={workspaceFolders:folders,textDocuments:[],
    getWorkspaceFolder:target=>folders.find(d=>target.fsPath.startsWith(d.uri.fsPath+pathAuto.sep)),
    registerTextDocumentContentProvider(){},onDidCloseTextDocument(){},onDidChangeWorkspaceFolders(){},onDidChangeConfiguration(){}}
  const vscode={window,workspace,StatusBarAlignment:{Right:1},ProgressLocation:{Notification:1},ViewColumn:{Active:1},
    commands:{registerCommand(id,fn){if(id==='journal.check') command=fn}}}
  const mockCheck={report,inspect:args=>{
    seen.push(args.file)
    return inspect({...args,library:args.root===f.root?f.library:g.library})
  }}
  const exports={}
  require('node:vm').runInNewContext(await fsAuto.readFile('src/extension.js','utf8'),{
    exports,require:id=>id==='vscode'?vscode:id==='./check'?mockCheck:local(id)})
  exports.activate({subscriptions:[]})
  await command()
  assert.deepEqual(seen,[f.file])
  window.activeTextEditor={document:{uri:uri(g.file)}}
  await command()
  await command(uri(g.file))
  assert.deepEqual(seen,[f.file,f.file,g.file])
  assert.equal(picks,0)
  group.activeTab.input={viewType:'markdown.preview'}
  choose=items=>{
    assert.equal(items.length,2)
    assert.equal(items[0].label,items[1].label)
    return items.find(x=>x.detail===f.root)
  }
  await command()
  assert.equal(seen.at(-1),f.file)
  choose=()=>undefined
  await command()
  assert.equal(picks,2)
  assert.equal(seen.length,4)
  assert.deepEqual(warnings,[])
  workspace.workspaceFolders=[]
  await command()
  assert.equal(warnings.length,1)
  assert.equal(seen.length,4)
})

const {repair,saveCopy}=require('../src/repair')
const yes=async()=>true
test('R19 取消不落盘，重建副本不覆盖已有文件，报告仅在允许时提供修复',async t=>{
  const f=await checkFixture(t)
  await fsAuto.appendFile(f.file,'我的批注 <script>bad()</script>')
  const [body,state]=await Promise.all([f.file,f.local].map(p=>fsAuto.readFile(p)))
  const r=await f.check()
  const html=report('测试',r,'nonce123')
  assert.match(html,/id="repair"/)
  assert.ok(!html.includes('<script>bad()'))
  assert.equal(await repair(f,r,async()=>false),undefined)
  await assert.rejects(fsAuto.stat(pathAuto.join(f.root,'会话日志','.backup')),{code:'ENOENT'})
  const copy=pathAuto.join(f.root,'重建副本.md')
  await saveCopy(copy,r.snapshot.expected,f.root)
  assert.equal(await fsAuto.readFile(copy,'utf8'),r.snapshot.expected)
  await assert.rejects(saveCopy(copy,'替换',f.root),/已存在/)
  await assert.rejects(saveCopy(f.file,'替换',f.root),/目录之外/)
  assert.deepEqual(await fsAuto.readFile(f.file),body)
  assert.deepEqual(await fsAuto.readFile(f.local),state)
  await fsAuto.appendFile(r.snapshot.table,'统计批注')
  const blocked=await f.check()
  assert.doesNotMatch(report('测试',blocked,'abc'),/id="repair"/)
  await assert.rejects(repair(f,blocked,yes),/不能/)
})
test('R19 删除、重复或乱序后重建，连续修复保留最近三份原件',async t=>{
  const f=await checkFixture(t)
  const initial=await fsAuto.readFile(f.file,'utf8')
  const second=initial.indexOf('## 第 2 轮')
  const edits=[initial.slice(0,second),initial+initial.slice(second),initial.slice(second)+initial.slice(0,second),'# 修改过的标题\n'+initial]
  const backups=[]
  for(const text of edits) {
    await fsAuto.writeFile(f.file,text)
    const {result,backup}=await repair(f,await f.check(),yes)
    assert.equal(result.status,'一致')
    assert.equal(await fsAuto.readFile(backup,'utf8'),text)
    assert.equal(await fsAuto.readFile(f.file,'utf8'),initial)
    backups.push(backup)
  }
  assert.equal((await fsAuto.readdir(pathAuto.dirname(backups[0]))).length,3)
  await assert.rejects(fsAuto.stat(backups[0]),{code:'ENOENT'})
  for(const p of backups.slice(1)) await fsAuto.stat(p)
})
test('R19 修复保留游标和用量，重启后第 3 轮只追加一次',async t=>{
  const f=await fixture(t)
  await f.append('a',title,...turn(1),...turn(2))
  const file=pathAuto.join(f.logs,'读书笔记.md')
  const args={...f,file}
  await fsAuto.writeFile(file,'缺少正文')
  const r=await inspect(args)
  const {table,local}=r.snapshot
  const old=await fsAuto.readFile(table)
  const fixed=await repair(args,r,yes)
  assert.equal(fixed.result.status,'一致')
  assert.deepEqual(await fsAuto.readFile(table),old)
  assert.deepEqual(JSON.parse(await fsAuto.readFile(local)).cursor,r.snapshot.data.cursor)
  const scan=monitor({...f,onError:e=>{throw e}})
  await fsAuto.appendFile(r.snapshot.source,serialize(turn(3)))
  await scan();await scan()
  assert.match(await fsAuto.readFile(table,'utf8'),/合计 \| 45 /)
  assert.equal((await inspect(args)).status,'一致')
  assert.equal((await fsAuto.readFile(file,'utf8')).match(/答复 3/g).length,1)
})
test('R19 拒绝过期报告、并发写入和未保存修改',async t=>{
  const f=await checkFixture(t)
  await fsAuto.appendFile(f.file,'手写')
  const r=await f.check()
  await require('../src/state').exclusive(r.snapshot.key,async()=>{
    await assert.rejects(repair(f,r,yes),/正在写入/)
  })
  await assert.rejects(repair({...f,dirty:()=>true},r,yes),/变化/)
  await assert.rejects(repair(f,r,async()=>{await fsAuto.appendFile(f.jsonl,serialize(turn(3)));return true}),/变化/)
  assert.match(await fsAuto.readFile(f.file,'utf8'),/手写$/)
})
test('R19 备份失败不替换，状态提交失败回退为修复前的原件',async t=>{
  const f=await checkFixture(t)
  await fsAuto.appendFile(f.file,'个人批注')
  const r=await f.check()
  const original=await fsAuto.readFile(f.file)
  const open=fsAuto.open
  const fail=t.mock.method(fsAuto,'open',async(file,...args)=>{
    if(file.includes('.backup')) throw Error('模拟备份失败')
    return open(file,...args)
  })
  await assert.rejects(repair(f,r,yes),/备份失败/)
  fail.mock.restore()
  assert.deepEqual(await fsAuto.readFile(f.file),original)
  const rename=fsAuto.rename
  let commits=0
  t.mock.method(fsAuto,'rename',async(a,b)=>{
    if(b===f.local && ++commits===2) throw Error('模拟状态提交失败')
    return rename(a,b)
  })
  await assert.rejects(repair(f,r,yes),/已恢复原文件/)
  assert.deepEqual(await fsAuto.readFile(f.file),original)
})

test('R19 替换后 IDE 退出，下一轮以已确认摘要恢复续写',async t=>{
  const f=await checkFixture(t)
  const expected=await fsAuto.readFile(f.file)
  const data=JSON.parse(await fsAuto.readFile(f.local,'utf8'))
  delete data.digests
  data.repairDigest=require('node:crypto').createHash('sha256').update(expected).digest('hex')
  data.outputs[0].stamp='before-repair'
  await fsAuto.writeFile(f.local,JSON.stringify(data))
  await f.append('a',...turn(3))
  assert.deepEqual(f.errors,[])
  assert.equal((await f.check()).status,'一致')
  assert.equal(JSON.parse(await fsAuto.readFile(f.local)).repairDigest,undefined)
})
test('R19 报告按钮串联原生差异、另存、确认和复检',async t=>{
  const f=await checkFixture(t)
  const local=require('node:module').createRequire(require.resolve('../src/extension'))
  const uri=fsPath=>({fsPath,scheme:'file'})
  const target=pathAuto.join(f.root,'另存.md')
  const expected=await fsAuto.readFile(f.file,'utf8')
  await fsAuto.appendFile(f.file,'手写')
  let button,checkCommand,provider,diff
  const panel={webview:{onDidReceiveMessage(fn){button=fn}}}
  const vscode={Uri:{file:uri,from:o=>({...o,toString:()=>o.path})},
    ProgressLocation:{Notification:1},StatusBarAlignment:{Right:1},ViewColumn:{Active:1},
    workspace:{textDocuments:[],getWorkspaceFolder:()=>({uri:uri(f.root)}),
      registerTextDocumentContentProvider(_,p){provider=p},
      onDidCloseTextDocument(){},onDidChangeWorkspaceFolders(){},onDidChangeConfiguration(){}},
    commands:{registerCommand(id,fn){if(id==='journal.check') checkCommand=fn},
      executeCommand(id,left,right){assert.equal(id,'vscode.diff');diff=[left,right].map(u=>provider.provideTextDocumentContent(u))}},
    window:{createStatusBarItem:()=>({show(){}}),withProgress:(_,fn)=>fn(),createWebviewPanel:()=>panel,
      showSaveDialog:()=>uri(target),showInformationMessage(){},showErrorMessage:m=>assert.fail(m),
      showWarningMessage:(_,opts,btn)=>{assert.equal(opts.modal,true);return btn}}}
  const exports={}
  require('node:vm').runInNewContext(await fsAuto.readFile('src/extension.js','utf8'),{
    exports,require:id=>id==='vscode'?vscode:id==='./check'?{report,inspect:a=>inspect({...a,library:f.library})}:
      id==='./repair'?{saveCopy,repair:(a,r,c)=>repair({...a,library:f.library},r,c)}:local(id)})
  exports.activate({subscriptions:[]})
  await checkCommand(uri(f.file))
  await button('diff')
  assert.deepEqual(diff,[expected+'手写',expected])
  await button('copy')
  assert.equal(await fsAuto.readFile(target,'utf8'),expected)
  await button('repair')
  assert.match(panel.webview.html,/<h1>一致/)
  assert.equal(await fsAuto.readFile(f.file,'utf8'),expected)
})

async function statusFixture(t,preview) {
  const f=await fixture(t)
  await f.append('a',title,...turn(1))
  await f.append('b',{...title,title:'另一个会话'},...turn(1),...turn(2))
  const ctx={subscriptions:[]}
  const item={show(){},dispose(){}}
  const mock={id:'a',enabled:true,actions:[],warnings:[]}
  const config={get:()=>mock.enabled,update:async(key,value,scope)=>{
    assert.equal(key,'autoSave')
    assert.equal(scope,1)
    mock.enabled=value
  }}
  const api={
    Uri:{file:fsPath=>({fsPath,scheme:'file'})},ConfigurationTarget:{Global:1},
    StatusBarAlignment:{Right:1},
    workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:f.root}}],
      getConfiguration:()=>config,onDidChangeConfiguration(){},onDidChangeWorkspaceFolders(){}},
    commands:{registerCommand(){},executeCommand:async(cmd,...args)=>{
      if(cmd===require('../src/session').command) {
        if(mock.fail) throw Error('unsupported')
        return mock.id
      }
      mock.actions.push([cmd,...args])
    }},
    window:{state:{focused:false},createStatusBarItem:()=>item,onDidChangeWindowState(){},
      showQuickPick:items=>{if(mock.switchTo) mock.id=mock.switchTo;return items.find(i=>i.id===mock.pick)},
      showWarningMessage:m=>mock.warnings.push(m)}
  }
  const bar=require('../src/status').start(api,ctx,f.library,preview)
  t.after(()=>ctx.subscriptions.forEach(s=>s?.dispose()))
  await bar.refresh()
  return {...f,mock,item,bar,api}
}
test('R21 当前会话轮次、用量、检查和后台活动相互隔离',async t=>{
  const {bar,item,root,mock,logs}=await statusFixture(t)
  const {sessionKey,fold}=require('../src/auto')
  const b=sessionKey(root,'b.jsonl')
  assert.equal(item.command,'journal.menu')
  assert.match(item.text,/已同步 1 轮/)
  assert.match(item.tooltip,/累计 Token  15/)
  assert.match(item.tooltip,/累计积分  0.13/)
  assert.match(item.tooltip,/缓存命中率  60.0%/)
  assert.match(item.tooltip,/最后同步/)
  assert.doesNotMatch(item.tooltip,/完整性检查/)
  bar.signal(b,'忙碌','正在同步',{root})
  assert.match(item.text,/已同步 1 轮/)
  mock.id='b'
  await bar.refresh()
  assert.match(item.text,/正在同步/)
  bar.signal(b,'同步','',{root,id:'b'})
  await bar.refresh()
  assert.match(item.text,/已同步 2 轮/)
  const file=fold(pathAuto.join(logs,'另一个会话.md'))
  bar.signal(file,'检查','有差异')
  assert.match(item.text,/存在差异/)
  bar.signal(file,'忙碌','正在修复',{root})
  assert.match(item.text,/正在修复/)
  bar.signal(file,'检查','一致')
  assert.match(item.text,/已同步 2 轮/)
  assert.match(item.tooltip,/检查  一致/)
  bar.signal(b,'错误','写入失败',{root})
  assert.match(item.text,/记录失败/)
  mock.id='a'
  await bar.refresh()
  assert.match(item.text,/已同步 1 轮/)
  assert.doesNotMatch(item.tooltip,/另一个会话|写入失败|检查  一致/)
})
test('R21 命令超时、丢失与空会话降级，重置不保留过期轮数',async t=>{
  const {bar,item,root,mock}=await statusFixture(t)
  const {activeId}=require('../src/session')
  assert.equal((await activeId({executeCommand:()=>new Promise(()=>{})},10)).reason,'会话不可用')
  mock.id=undefined
  await bar.refresh()
  assert.match(item.text,/等待对话/)
  mock.fail=true
  bar.signal('b','同步','',{root,id:'b'})
  await bar.refresh()
  assert.match(item.text,/最近.*2 轮/)
  assert.match(item.tooltip,/最近同步/)
  mock.fail=false;mock.id='not-here'
  await bar.refresh()
  assert.doesNotMatch(item.text,/已同步/)
  mock.id='b'
  await fsAuto.rm(pathAuto.join(root,'会话日志'),{recursive:true})
  await bar.refresh()
  assert.match(item.text,/等待记录/)
  assert.doesNotMatch(item.tooltip,/累计|2 轮/)
})
test('R21 快捷操作打开正确的日志、用量和检查，切换会话后取消旧选择',async t=>{
  const {bar,item,mock,logs,stats}=await statusFixture(t)
  for (const pick of ['body','stats','check','folder','history','settings']) {
    mock.pick=pick
    await bar.menu()
  }
  assert.deepEqual(mock.actions.map(a=>a[0]),['vscode.open','vscode.open','journal.check','revealFileInOS','journal.open','workbench.action.openSettings'])
  assert.equal(mock.actions[0][1].fsPath,pathAuto.join(logs,'读书笔记.md'))
  assert.equal(mock.actions[1][1].fsPath,pathAuto.join(stats,'读书笔记.md'))
  mock.pick='toggle'
  await bar.menu()
  assert.match(item.text,/已暂停/)
  await bar.menu()
  assert.match(item.text,/已同步/)
  mock.pick='body';mock.switchTo='b'
  await bar.menu()
  assert.equal(mock.actions.length,6)
  assert.equal(mock.warnings.length,1)
})
test('R21 状态事件顺序，只有成功提交后才通知已同步',async t=>{
  const f=await fixture(t)
  const events=[]
  const scan=monitor({...f,since:0,signal:(key,kind,text)=>events.push([kind,text]),onError:()=>{}})
  const file=pathAuto.join(f.source,'a.jsonl')
  for (const n of [1,2,3]) {
    if(n===3) await fsAuto.appendFile(pathAuto.join(f.logs,'读书笔记.md'),'批注')
    await fsAuto.appendFile(file,serialize(n===1?[title,...turn(n)]:turn(n)))
    await scan();await scan()
  }
  assert.deepEqual(events.slice(0,4),[['忙碌','正在初始化'],['同步',''],['忙碌','正在同步'],['同步','']])
  assert.equal(events.at(-1)[0],'错误')
  assert.equal(events.filter(x=>x[0]==='同步').length,2)
})

const {numberMessages,estimate,select}=require('../src/export')
test('R12 1000 轮连续区间和最近 N 轮，原轮号不变，超过总轮数自动截取',async()=>{
  const log=await run(...Array.from({length:1000},(_,i)=>turn(i+1)).flat())
  const rows=numberMessages(log.messages)
  for(const role of ['user','assistant','both']) {
    const last=select(log,rows,{mode:'last',count:50,role})
    const range=select(log,rows,{mode:'range',from:951,to:1000,role})
    assert.deepEqual(last,range)
    assert.equal(last.summary.turns,50)
    assert.equal(last.summary.messages,role==='both'?100:50)
    assert.match(last.body,/第 951 轮[\s\S]*第 1000 轮/)
    assert.doesNotMatch(last.body,/第 950 轮/)
    assert.equal(select(log,rows,{mode:'last',count:5000,role}).summary.turns,1000)
  }
  assert.deepEqual(select(log,rows,{mode:'all',role:'both'}).body,require('../src/auto').documents(log,'会话记录')[0])
})
test('R12、R22 重复发言、代码、工具和多段回复，按所选范围重算警告',async()=>{
  const line='  你好🌱\n~~~md\n## 第 999 轮\n~~~'
  const question={...ask,content:['<system-reminder>hidden</system-reminder>',line]}
  const log=await run(question,answer,{...answer,content:'补充'}, {type:'function_call_result',content:'skip'},question)
  const rows=numberMessages(log.messages)
  const first=select(log,rows,{mode:'range',from:1,to:1,role:'assistant'})
  assert.equal(first.summary.messages,2)
  assert.equal(first.summary.turns,1)
  assert.match(first.body,/第一答[\s\S]*补充/)
  assert.doesNotMatch(first.body,/未见到|你好|skip/)
  const users=select(log,rows,{mode:'all',role:'user'})
  assert.equal(users.body.split(line).length,3)
  assert.match(users.body,/未见到/)
  assert.doesNotMatch(users.body,/hidden|skip|第一答|补充/)
  assert.throws(()=>select(log,rows,{mode:'last',count:1,role:'assistant'}),/没有该角色/)
  const odd=await run(answer,ask,answer)
  const result=select(odd,numberMessages(odd.messages),{mode:'all',role:'user'})
  assert.match(result.body,/开头可能不完整[\s\S]*第 2 轮/)
})
test('R12 不接受反向、越界、非整数、空范围及未知角色',async()=>{
  const log=await run(ask,answer)
  const rows=numberMessages(log.messages)
  for(const count of [NaN,Infinity,0,-5,1.5,'1'])
    assert.throws(()=>select(log,rows,{mode:'last',count,role:'both'}))
  for(const [from,to] of [[2,1],[0,1],[1,2],[1.2,1.3]])
    assert.throws(()=>select(log,rows,{mode:'range',from,to,role:'both'}))
  assert.throws(()=>select(log,rows,{mode:'all',role:'tool'}))
  assert.throws(()=>select(log,[],{mode:'all',role:'both'}))
})
test('R23 估算按输出字符计算，不读取实际计费用量',async()=>{
  assert.deepEqual(estimate('你好abcd🌱'),{characters:7,tokens:5})
  const log=await read('examples/demo.jsonl')
  const {body,summary}=select(log,numberMessages(log.messages),{mode:'all',role:'both'})
  assert.equal(summary.characters,[...body].length)
  assert.equal(summary.tokens,estimate(body).tokens)
  assert.ok(summary.tokens>0 && summary.tokens<log.usage.total_tokens)
})
test('R12 状态栏预览与导出只使用明确匹配的会话',async t=>{
  let sourceFile
  const {mock,bar,source}=await statusFixture(t,file=>{sourceFile=file})
  mock.pick='preview'
  await bar.menu()
  assert.equal(await fsAuto.realpath(sourceFile),await fsAuto.realpath(pathAuto.join(source,'a.jsonl')))
  mock.id='b'
  await bar.menu()
  assert.equal(await fsAuto.realpath(sourceFile),await fsAuto.realpath(pathAuto.join(source,'b.jsonl')))
})
test('R23 Webview 对话框会忽略过期结果，输入非法时禁用复制及保存',async()=>{
  const log=await run(...turn(1),...turn(2))
  const html=render(log,'样例','nonce123')
  const ids=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],{}]))
  ids.selection.elements={mode:{value:'all'},role:{value:'both'}}
  ids.exportDialog.showModal=()=>{ids.exportDialog.open=true}
  let latest,receive
  require('node:vm').runInNewContext(html.match(/<script nonce="nonce123">([\s\S]+)<\/script>/)[1],{
    acquireVsCodeApi:()=>({postMessage:m=>{latest=m}}),
    document:{getElementById:id=>ids[id]},window:{addEventListener:(_,fn)=>{receive=fn}},
    clearTimeout(){},setTimeout:fn=>fn()
  })
  ids.custom.onclick()
  assert.equal(latest.type,'estimate')
  const stale=latest
  ids.selection.elements.mode.value='last'
  ids.count.valueAsNumber=1
  ids.selection.oninput()
  const summary=select(log,numberMessages(log.messages),latest.options).summary
  receive({data:{...stale,summary}})
  assert.equal(ids.copySelection.disabled,true)
  receive({data:{...latest,summary}})
  assert.match(ids.estimate.textContent,/约 .* Token/)
  assert.equal(ids.copySelection.disabled,false)
  ids.copySelection.onclick()
  assert.equal(latest.type,'copySelection')
  ids.selection.oninput()
  receive({data:{...latest,error:'无效范围'}})
  assert.equal(ids.copySelection.disabled,true)
  assert.equal(ids.saveSelection.disabled,true)
  assert.equal(ids.summary.textContent,'无效范围')
  ids.users.onclick()
  assert.equal(latest.type,'users')
})
