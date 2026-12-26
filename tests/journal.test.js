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
 await action({type:'copy',revision:1})
 await action({type:'save',revision:1})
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
 await action({type:'refresh',revision:1})
 await send('copySelection')
 assert.equal(clip,original)
 assert.ok(webview.html.includes('第 4 章'))
 const {file}=await family(t)
 vscode.window.showOpenDialog=async()=>[{fsPath:file('B')}]
 await open()
 assert.match(webview.html,/仅本分支新增/)
 const branchOptions={mode:'added',role:'user',from:1,to:1}
 await send('estimate',branchOptions)
 await send('copySelection',branchOptions)
 assert.match(clip,/本分支新增[\s\S]*第 2 轮[\s\S]*问题 3/)
 assert.doesNotMatch(clip,/问题 1|答复/)
 assert.equal(reply.summary.tokens,estimate(clip).tokens)
 assert.equal(reply.summary.characters,[...clip].length)
 const branchOutput=pathAuto.join(tmp,'新增.md')
 vscode.window.showSaveDialog=async()=>({scheme:'file',fsPath:branchOutput})
 await send('saveSelection',branchOptions)
 assert.equal(fs.readFileSync(branchOutput,'utf8'),clip)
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
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/总消耗 Token \| 912,317 [\s\S]*缓存命中率 \| 68.1% [\s\S]*消耗积分 \| 11.52 /)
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
  assert.ok(io.body>0 && io.stats>0 && io.stats<700)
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
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/总消耗 Token \| 60 /)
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
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'读书笔记.md'),'utf8'),/总消耗 Token \| 45 /)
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
  assert.match(await fsAuto.readFile(pathAuto.join(stats,'新名称.md'),'utf8'),/总消耗 Token \| 30 /)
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
  assert.match(await fsAuto.readFile(table,'utf8'),/总消耗 Token \| 45 /)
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

test('R24 汇总在前、字段和值两列、按总输入算命中率，明细不含合计行',async t=>{
  const f=await fixture(t)
  const first=turn(1),second=turn(2)
  for(const [pair,total,input,hit,think] of [[first,17298,17256,0,37],[second,18024,17984,17216,35]]) {
    Object.assign(pair[1].providerData.rawUsage,{total_tokens:total,prompt_tokens:input,
      completion_tokens:total-input,prompt_cache_hit_tokens:hit,prompt_cache_miss_tokens:input-hit,
      completion_thinking_tokens:think,credit:0})
  }
  await f.append('a',title,...first)
  const file=pathAuto.join(f.stats,'读书笔记.md')
  const prior=await fsAuto.readFile(file,'utf8')
  await f.append('a',...second)
  const text=await fsAuto.readFile(file,'utf8')
  const [summary,details]=text.split('## 请求明细')
  const rows=summary.split('\n').filter(line=>line.startsWith('|')).map(s=>s.split('|').slice(1,-1).map(x=>x.trim()))
  assert.ok(rows.every(r=>r.length===2))
  assert.deepEqual(rows.slice(2).map(r=>r[1]),['35,322','48.9%','0','35,240','82','17,216','18,024','0','72'])
  assert.ok(details.startsWith(prior.split('## 请求明细')[1]))
  assert.doesNotMatch(text,/\| 合计/)
  assert.deepEqual(f.errors,[])
})

test('R24 启动时转换旧表，保留正文及手改用量表',async t=>{
  for(const edit of [false,true]) {
    const f=await fixture(t)
    await f.append('a',title,...turn(1))
    const file=pathAuto.join(f.stats,'读书笔记.md')
    const body=pathAuto.join(f.logs,'读书笔记.md')
    const local=pathAuto.join(f.root,'会话日志','.state',(await fsAuto.readdir(pathAuto.join(f.root,'会话日志','.state')))[0])
    const old=JSON.parse(await fsAuto.readFile(local,'utf8'))
    const footer='| 合计 | 15 | 10 | 5 | 6 | 4 | 0 | 2 | 0.13 | 60.0% |\n'
    const previous='# 读书笔记 · Token 消费记录\n\n'+(await fsAuto.readFile(file,'utf8')).split('## 请求明细\n\n')[1]+footer
    await fsAuto.writeFile(file,previous)
    delete old.summaryOffset
    old.footerBytes=Buffer.byteLength(footer)
    old.outputs=await require('../src/increment').outputs([body,file])
    if(edit) await fsAuto.appendFile(file,'手写内容')
    await fsAuto.writeFile(local,JSON.stringify(old))
    const start=(await fsAuto.stat(body)).mtimeMs
    const scan=monitor({...f,since:Date.now()+5000,onError:e=>f.errors.push(e.message)})
    await scan();await scan()
    assert.equal((await fsAuto.stat(body)).mtimeMs,start)
    if(edit) {
      assert.match(f.errors[0],/手动修改/)
      assert.equal(await fsAuto.readFile(file,'utf8'),previous+'手写内容')
    } else {
      assert.deepEqual(f.errors,[])
      assert.match(await fsAuto.readFile(file,'utf8'),/## 用量汇总/)
      assert.ok(JSON.parse(await fsAuto.readFile(local,'utf8')).summaryOffset>0)
    }
  }
})

const {readPreview}=require('../src/fork')
const marker=parent=>({type:'session-meta',meta:{forkedFrom:parent}})
async function forkFiles(t) {
  const {source}=await fixture(t)
  const file=id=>pathAuto.join(source,id+'.jsonl')
  const put=(id,rows)=>fsAuto.writeFile(file(id),serialize(rows))
  const get=id=>readPreview(file(id))
  return {put,get,file}
}
test('R25 三级分叉：从继承区再分叉时仍指向直接父会话，父分支续聊不混入',async t=>{
  const {put,get,file}=await forkFiles(t)
  const a=[1,2,3,4,5].flatMap(turn)
  const b=[1,2,3,6,7,8].flatMap(turn)
  const c=[1,2,3,6,9,10,11].flatMap(turn)
  const copied=(rows,n)=>rows.slice(0,n*2).map(r=>({...r,id:'copy-'+r.id}))
  await put('A',[title,...a])
  await put('B',[title,...copied(a,3),marker('A'),...b.slice(6)])
  await put('C',[title,...copied(b,4),marker('B'),...c.slice(8)])
  await put('D',[title,...copied(c,2),marker('C'),...turn(12),...turn(13)])
  const root=await get('A')
  assert.equal(root.branch.kind,'root')
  assert.equal(root.branch.added,5)
  for(const [id,parent,point,added,requestId] of [['B','A',3,3,'req-3'],['C','B',4,3,'req-6'],['D','C',2,2,'req-2']]) {
    const log=await get(id)
    const branch=log.branch
    assert.equal(branch.verified,true)
    assert.equal(branch.parentId,parent)
    assert.equal(branch.requestId,requestId)
    assert.equal(branch.point,point)
    assert.equal(branch.inherited,point)
    assert.equal(branch.added,added)
    assert.equal(log.messages.length,(point+added)*2)
    const plain=await read(file(id))
    assert.deepEqual(require('../src/auto').documents(log,'示例'),require('../src/auto').documents(plain,'示例'))
    assert.equal(markdown(log),markdown(plain))
    assert.equal(log.usage.total_tokens,15*(point+added))
    assert.match(render(log,'demo'),/已核实/)
  }
})
test('R25 无新消息、同名兄弟和多次工具调用均按对话轮次识别',async t=>{
  const {put,get}=await forkFiles(t)
  const [q,a]=turn(1)
  const tool={type:'function_call',providerData:{...a.providerData,messageId:'tool1'}}
  const first=[q,tool,a,{...a,id:'supplement',content:'补充'}]
  await put('root',[title,...first,...turn(2)])
  await put('left',[...first,marker('root')])
  await put('right',[...first,marker('root'),...turn(3)])
  for(const [id,n] of [['left',0],['right',1]]) {
    const {branch}=await get(id)
    assert.equal(branch.parentId,'root')
    assert.equal(branch.point,1)
    assert.equal(branch.added,n)
  }
})
test('R25 父文件缺失仍保留原文与本地轮数，不虚构已验证的分叉点',async t=>{
  const {put,get}=await forkFiles(t)
  await put('child',[...turn(1),marker('missing'),...turn(2)])
  const log=await get('child')
  assert.equal(log.branch.verified,false)
  assert.equal(log.branch.point,undefined)
  assert.equal(log.branch.parentId,'missing')
  assert.equal(log.branch.inherited,1)
  assert.equal(log.branch.added,1)
  assert.match(render(log,'test'),/仅本地标记/)
  assert.match(markdown(log),/答复 2/)
})
test('R25 冲突标记、路径越界、自引用、残缺和错误父记录均不误判',async t=>{
  const {put,get,file}=await forkFiles(t)
  await put('root',turn(2))
  const [q,a]=turn(1)
  for(const rows of [[q,a,marker('root')],[q,a,marker('root'),marker('other')],
    [q,a,marker('../other')],[q,a,marker('child')],[q,marker('root'),a],
    [q,a,marker(null)],[marker('root'),q,a],[a]]) {
    await put('child',rows)
    const log=await get('child')
    assert.equal(log.branch.kind,'unknown')
    assert.ok(log.messages.length)
  }
  await fsAuto.appendFile(file('child'),'{bad')
  assert.equal((await get('child')).branch.kind,'unknown')
})
test('R25 父标题变化后重新读取可识别，显示时转义，导出不包含元数据',async t=>{
  const {put,get}=await forkFiles(t)
  await put('root',[title,...turn(1)])
  await put('child',[...turn(1),marker('root')])
  assert.equal((await get('child')).branch.parentTitle,title.title)
  await put('root',[title,...turn(1),{type:'custom-title',customTitle:'<script>父标题</script>'}])
  const log=await get('child')
  assert.match(render(log,'分支'),/&lt;script&gt;父标题/)
  assert.doesNotMatch(markdown(log),/父标题|forkedFrom/)
})

test('R26-A 逐轮来源与祖先路径分离，向上游继承区再分叉，导出和用量保持原样',async t=>{
  const {put,get,file}=await forkFiles(t)
  const rows=ns=>ns.flatMap(turn)
  await put('A',[title,...rows([1,2,3,4,5])])
  await put('B',[title,...rows([1,2,3]),marker('A'),...rows([6,7,8])])
  await put('C',[title,...rows([1,2,3,6]),marker('B'),...rows([9,10,11])])
  await put('D',[title,...rows([1,2]),marker('C'),...rows([12,13])])
  for(const [id,seq] of Object.entries({A:'AAAAA',B:'AAABBB',C:'AAABCCC',D:'AADD'})){
    const log=await get(id),b=log.branch
    assert.equal(b.depth,'ABCD'.indexOf(id))
    assert.equal(b.rootId,'A')
    assert.equal(b.complete,true)
    assert.equal(b.path.map(n=>n.id).join(''),'ABCD'.slice(0,b.depth+1))
    assert.equal(b.origins.join(''),seq)
    const plain=await read(file(id))
    assert.equal(markdown(plain),markdown(log))
    assert.deepEqual(require('../src/auto').documents(log,'样例'),require('../src/auto').documents(plain,'样例'))
    if(id==='D'){
      assert.deepEqual(b.path.map(n=>n.point),[undefined,3,4,2])
      const html=render(log,'D')
      assert.match(html,/分叉深度 3/)
      assert.equal(html.split('继承自 读书笔记 · A').length-1,2)
      assert.equal(html.split('本分支新增').length-1,2)
    }
  }
})
test('R26-A 祖先缺失后仅显示可证实的部分，补回父文件后刷新可恢复',async t=>{
  const {put,get}=await forkFiles(t)
  await put('B',[...turn(1),marker('A'),...turn(2)])
  await put('C',[...turn(1),...turn(2),marker('B'),...turn(3)])
  const broken=await get('C')
  assert.equal(broken.branch.verified,true)
  assert.equal(broken.branch.rootId,null)
  assert.equal(broken.branch.depth,null)
  assert.deepEqual(broken.branch.origins,[null,'B','C'])
  assert.match(render(broken,'C'),/根会话待确认/)
  await put('A',[...turn(1)])
  assert.deepEqual((await get('C')).branch.origins,['A','B','C'])
})
test('R26-A 遇到循环不会重复加载或猜测根会话',async t=>{
  const {put,get}=await forkFiles(t)
  await put('X',[...turn(1),marker('Y')])
  await put('Y',[...turn(1),marker('X')])
  const log=await get('X')
  assert.equal(log.branch.complete,false)
  assert.equal(log.branch.rootId,null)
  assert.match(log.branch.reason,/循环/)
  assert.equal(log.branch.path.length,2)
  assert.deepEqual(log.branch.origins,[null])
})
test('R26-A 上游正文冲突时保留直接父关系；祖先标题安全转义',async t=>{
  const {put,get}=await forkFiles(t)
  await put('A',turn(9))
  await put('B',[...turn(1),marker('A'),...turn(2)])
  await put('C',[...turn(1),...turn(2),marker('B'),...turn(3)])
  const b=(await get('C')).branch
  assert.equal(b.parentId,'B')
  assert.equal(b.verified,true)
  assert.equal(b.complete,false)
  assert.deepEqual(b.origins,[null,null,'C'])
  await put('A',[{type:'ai-title',aiTitle:'<img src=x>'},...turn(1)])
  const html=render(await get('C'),'C')
  assert.ok(html.includes('&lt;img src=x&gt;')&&!html.includes('<img src=x>'))
})
test('R26-A 多段回复和无新增分支不制造额外轮次',async t=>{
  const {put,get}=await forkFiles(t)
  const prefix=[...turn(1),{...answer,content:'补充',providerData:{conversationRequestId:'req-1'}}]
  await put('A',prefix)
  await put('B',[...prefix,marker('A')])
  await put('C',[...prefix,marker('B')])
  const l=await get('C')
  assert.equal(l.branch.depth,2)
  assert.deepEqual(l.branch.origins,['A'])
  assert.equal(l.branch.added,0)
  assert.equal(render(l,'C').split('继承自').length-1,1)
})

const {related,inLibrary}=require('../src/fork')
async function family(t) {
  const {put,get,file}=await forkFiles(t)
  const lib=pathAuto.dirname(pathAuto.dirname(file('A')))
  const find=async id=>related(file(id),await get(id),lib)
  await put('A',[title,...turn(1),...turn(2)])
  await put('B',[title,...turn(1),marker('A'),...turn(3)])
  await put('C',[title,...turn(1),marker('B'),...turn(4)])
  await put('E',[title,...turn(1),marker('A')])
  await put('F',[title,...turn(1),...turn(2),marker('A')])
  return {put,get,file,lib,find}
}
test('R26-B 同名、多层、同点及不同点，排除自己和非直接后代',async t=>{
  const {find}=await family(t)
  const a=await find('A'),b=await find('B'),e=await find('E')
  assert.deepEqual(a.children.map(n=>n.id),['B','E','F'])
  assert.equal(b.parent.id,'A')
  assert.equal(b.parent.point,1)
  assert.deepEqual(b.children.map(n=>n.id),['C'])
  assert.deepEqual(b.same.map(n=>n.id),['E'])
  assert.deepEqual(e.same.map(n=>n.id),['B'])
  assert.deepEqual(b.different.map(n=>[n.id,n.point]),[['F',2]])
  assert.deepEqual((await find('C')).same,[])
  assert.deepEqual(Object.keys(b.same[0]).sort(),['added','id','point','short','time','title'])
})
test('R26-B 不匹配的继承区、缺失父文件和循环不推测兄弟',async t=>{
  const {put,find,file}=await family(t)
  await put('E',[...turn(8),marker('A')])
  const b=await find('B')
  assert.equal(b.skipped,1)
  assert.deepEqual(b.same,[])
  await fsAuto.unlink(file('A'))
  const orphan=await find('B')
  assert.equal(orphan.unverified,true)
  assert.deepEqual(orphan.different,[])
  assert.equal(orphan.children[0].id,'C')
  await put('A',[...turn(1),marker('B')])
  assert.equal((await find('B')).unverified,true)
})
test('R26-B 限定项目目录，取消查询与过期预览',async t=>{
  const {file,lib,get,put}=await family(t)
  const log=await get('B')
  assert.equal(inLibrary(file('B'),lib),true)
  assert.equal(inLibrary(file('B'),pathAuto.dirname(lib)),false)
  await assert.rejects(related(file('B'),log,pathAuto.dirname(lib)),/本机会话库/)
  assert.equal(await related(file('B'),log,lib,()=>true),undefined)
  await put('B',[...turn(1),marker('A')])
  await assert.rejects(related(file('B'),log,lib),/刷新/)
})
test('R26-B 预览按需展开一次，丢弃旧消息，标题按纯文本显示',async t=>{
  const {get,find}=await family(t)
  const log=await get('B')
  assert.doesNotMatch(render(log,'外部文件','abc'),/id="relations"/)
  const html=render(log,'B','abc',undefined,4,true)
  const make=()=>({nodes:[],appendChild(n){this.nodes.push(n)},get childElementCount(){return this.nodes.length}})
  const ids=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],make()]))
  let receive
  const sent=[]
  require('node:vm').runInNewContext(html.match(/<script nonce="abc">([\s\S]+)<\/script>/)[1],{
    acquireVsCodeApi:()=>({postMessage:m=>sent.push(m)}),
    document:{getElementById:id=>ids[id],createElement:make},window:{addEventListener:(_,fn)=>{receive=fn}}
  })
  assert.equal(sent.length,0)
  ids.relations.open=true
  ids.relations.ontoggle()
  ids.relations.ontoggle()
  assert.equal(sent.length,1)
  assert.equal(sent[0].type,'related')
  const data=await find('B')
  data.same[0].title='<script>example</script>'
  receive({data:{revision:3,type:'related',data}})
  assert.equal(ids.relatedList.childElementCount,0)
  receive({data:{revision:4,type:'related',data}})
  assert.match(JSON.stringify(ids.relatedList),/同点兄弟会话/)
  assert.equal(ids.relatedList.nodes[5].nodes[0].nodes[0].textContent,data.same[0].title)
})

test('R27-A 按直接边界分段，多段回复、原轮号与角色筛选保持一致',async t=>{
  const {put,get}=await forkFiles(t)
  const prefix=[...turn(1),{...turn(1)[1],id:'extra',content:'补充回复'}]
  await put('A',[{type:'ai-title',title:'私有父标题'},...prefix,...turn(99)])
  await put('B',[...prefix,marker('A'),...turn(3),turn(4)[0]])
  const log=await get('B'), rows=numberMessages(log.messages)
  const part=(mode,role='both')=>select(log,rows,{mode,role,from:1,to:1})
  const old=part('inherited'), added=part('added')
  assert.equal(old.summary.messages,3)
  assert.match(old.body,/继承自直接父会话[\s\S]*补充回复/)
  assert.doesNotMatch(old.body,/私有父标题|问题 3|答复 99|问题 99/)
  assert.doesNotMatch(added.body,/问题 1|补充回复|私有父标题/)
  assert.match(added.body,/## 第 2 轮[\s\S]*## 第 3 轮/)
  assert.match(added.body,/尚未见到 AI 回复/)
  assert.doesNotMatch(part('added','user').body,/答复/)
  const ai=part('added','assistant')
  assert.equal(ai.summary.turns,1)
  assert.equal(ai.summary.end,3)
  assert.doesNotMatch(ai.body,/问题|## 第 3 轮/)
  assert.equal(ai.summary.tokens,estimate(ai.body).tokens)
  assert.equal(part('inherited','assistant').summary.messages,2)
  const cross=select(log,rows,{mode:'range',from:1,to:2,role:'both'})
  assert.equal(cross.summary.messages,5)
  assert.doesNotMatch(cross.body,/分叉|问题 4/)
  assert.doesNotMatch(markdown(log),/分叉|本分支新增/)
})
test('R27-A 无新增和新增仅提问，禁用空选段并保留继承导出',async t=>{
  const {put,get}=await family(t)
  const empty=await get('E'), html=render(empty,'E','nonce')
  assert.match(html,/value="added" disabled/)
  assert.match(html,/本分支尚无新增对话/)
  const pick=(log,mode,role='both')=>select(log,numberMessages(log.messages),{mode,role})
  assert.throws(()=>pick(empty,'added'),/尚无新增/)
  assert.equal(pick(empty,'inherited').summary.turns,1)
  await put('E',[...turn(1),marker('A'),turn(2)[0]])
  const pending=await get('E')
  assert.throws(()=>pick(pending,'added','assistant'),/没有该角色/)
  assert.equal(pick(pending,'added','user').summary.messages,1)
  assert.match(render(pending,'E','nonce'),/仅本分支新增<\/label><small>第 2 轮/)
})
test('R27-A 根会话、缺父、前缀冲突和循环不能绕过主机端限制',async t=>{
  const {get,put}=await family(t)
  await put('missing',[...turn(1),marker('absent')])
  await put('conflict',[...turn(9),marker('A')])
  await put('X',[...turn(1),marker('Y')])
  await put('Y',[...turn(1),marker('X')])
  for(const id of ['A','missing','conflict','X']){
    const log=await get(id),rows=numberMessages(log.messages)
    const html=render(log,id,'nonce')
    assert.doesNotMatch(html,/value="inherited"/)
    if(id==='X') assert.match(html,/来源存在循环/)
    for(const mode of ['inherited','added'])
      assert.throws(()=>select(log,rows,{mode,role:'both',point:1}),/分支|分叉/)
    assert.ok(select(log,rows,{mode:'all',role:'both'}).body)
  }
})
test('R27-A 远端祖先缺失仍按直接父分叉，继承区再分叉不按最早来源切分',async t=>{
  const {get,file}=await family(t)
  for(const complete of [true,false]){
    if(!complete) await fsAuto.unlink(file('A'))
    const log=await get('C')
    assert.equal(log.branch.complete,complete)
    const rows=numberMessages(log.messages)
    const result=select(log,rows,{mode:'added',role:'both'})
    assert.match(result.body,/问题 4/)
    assert.doesNotMatch(result.body,/问题 1|问题 3/)
    assert.equal(result.summary.start,2)
  }
})

async function branchFixture(t,...rows) {
  const f=await fixture(t)
  await f.append('child',title,...rows)
  const file=pathAuto.join(f.logs,title.title+'.md')
  const table=pathAuto.join(f.stats,title.title+'.md')
  const local=pathAuto.join(f.root,'会话日志','.state',require('../src/auto').sessionKey(f.root,'child.jsonl')+'.json')
  const sourceFile=pathAuto.join(f.source,'child.jsonl')
  const text=()=>fsAuto.readFile(file,'utf8')
  const data=async()=>JSON.parse(await fsAuto.readFile(local,'utf8'))
  const check=()=>inspect({...f,file})
  const verify=async()=>{
    assert.deepEqual(f.errors,[])
    assert.equal((await check()).status,'一致')
    assert.equal((await text()).split('> 以上为继承内容').length,2)
    assert.equal(await fsAuto.readFile(table,'utf8'),require('../src/auto').documents(await require('../src/auto').readForSync(sourceFile),title.title)[1])
    assert.equal((await data()).format,2)
    assert.match((await data()).forkDigest,/^[a-f0-9]{64}$/)
  }
  return {...f,file,table,local,sourceFile,text,data,check,verify}
}

test('R27-B 继承六轮后再续聊，分界在多段回复之后，原地增量且用量不变',async t=>{
  const extra={...turn(6)[1],id:'extra',content:'补充段落'}
  const f=await branchFixture(t,...[1,2,3,4,5,6].flatMap(turn),extra,marker('parent12345678'))
  await f.verify()
  const before=await f.text(),ino=(await fsAuto.stat(f.file)).ino
  assert.match(before,/按本地标记[\s\S]*父会话 ID：parent12  \n> 继承轮数：6 轮/)
  assert.doesNotMatch(before,/parent12345678/)
  assert.match(before,/补充段落\n\n---\n\n> 以上为继承内容\n\n---\n$/)
  await f.append('child',...turn(7))
  await f.verify()
  assert.equal((await fsAuto.stat(f.file)).ino,ino)
  assert.ok((await f.text()).startsWith(before+'\n## 第 7 轮'))
  assert.equal((await f.data()).digests,undefined)
})
test('R27-B 标记单独到达或与新回合同批到达，检查与全量渲染一致',async t=>{
  for(const batch of [false,true]){
    const f=await branchFixture(t,...turn(1))
    assert.doesNotMatch(await f.text(),/分支会话/)
    await f.append('child',marker('parent'),...(batch?turn(2):[]))
    await f.verify()
    if(!batch) await f.append('child',...turn(2))
    await f.verify()
    assert.match(await f.text(),/答复 1[\s\S]*以上为继承内容[\s\S]*第 2 轮/)
  }
})
test('R27-B 旧状态按旧版检查，续聊升级一次，保护旧日志的手改内容',async t=>{
  for(const manual of [false,true]){
    const f=await branchFixture(t,...turn(1),marker('parent'))
    const legacy=require('../src/auto').documents(await read(f.sourceFile),title.title)[0]
    await fsAuto.writeFile(f.file,legacy)
    const state=await f.data()
    delete state.format
    delete state.forkDigest
    state.outputs=await require('../src/increment').outputs([f.file,f.table])
    delete state.digests
    await fsAuto.writeFile(f.local,JSON.stringify(state))
    assert.equal((await f.check()).status,'一致')
    if(manual) await fsAuto.appendFile(f.file,'手改')
    await f.append('child',...turn(2))
    if(manual) {
      assert.equal(await f.text(),legacy+'手改')
      assert.match(f.errors[0],/手动修改/)
      assert.equal((await f.data()).format,undefined)
    } else {
      await f.verify()
      assert.match(await f.text(),/以上为继承内容[\s\S]*第 2 轮/)
    }
  }
})
test('R27-B 分界被删后备份修复，续写和手动重置保持一致',async t=>{
  const f=await branchFixture(t,...turn(1),marker('parent'),...turn(2))
  const original=await f.text(),edited=original.replace('> 以上为继承内容','批注')
  await fsAuto.writeFile(f.file,edited)
  const diff=await f.check()
  assert.equal(diff.status,'有差异')
  const {backup,result}=await repair(f,diff,yes)
  assert.equal(result.status,'一致')
  assert.equal(await fsAuto.readFile(backup,'utf8'),edited)
  assert.equal(await f.text(),original)
  await f.append('child',...turn(3))
  await f.verify()
  const before=await f.text()
  await fsAuto.rm(pathAuto.join(f.root,'会话日志'),{recursive:true})
  await f.scan();await f.scan()
  await assert.rejects(f.text(),{code:'ENOENT'})
  await f.append('child',...turn(4))
  await f.verify()
  assert.ok((await f.text()).startsWith(before+'\n## 第 4 轮'))
})
test('R27-B 来源标记消失、替换或冲突时保留原日志，不允许修复覆盖',async t=>{
  for(const markers of [[],[marker('other')],[marker('parent'),marker('other')]]){
    const f=await branchFixture(t,...turn(1),marker('parent'))
    const original=await f.text()
    await fsAuto.writeFile(f.sourceFile,serialize([title,...turn(1),...markers,...turn(2)]))
    await f.scan();await f.scan()
    assert.equal(await f.text(),original)
    assert.match(f.errors[0],/分叉标记/)
    const result=await f.check()
    assert.equal(result.status,'无法确认')
    assert.equal(result.snapshot,undefined)
  }
})

test('R28-A 按直接分叉点拆分，三组用量不影响日志、导出和普通预览',async t=>{
  const {get,file}=await family(t)
  const root=await get('A')
  assert.equal(root.branchUsage,undefined)
  assert.doesNotMatch(render(root,'A'),/<table>/)
  for(const id of ['B','C']){
    const log=await get(id),plain=await read(file(id))
    const {added,inherited,total,issues}=log.branchUsage
    assert.deepEqual(issues,[])
    assert.equal(added.usage.total_tokens,15)
    assert.equal(inherited.usage.total_tokens,15)
    assert.deepEqual(total.usage,plain.usage)
    assert.equal(plain.branchUsage,undefined)
    assert.equal(markdown(log),markdown(plain))
    const html=render(log,id)
    assert.match(html,/本支新增 15 Token/)
    assert.match(html,/路径累计[\s\S]*总 Token<\/th><td>15<\/td><td>15<\/td><td>30<\/td>/)
    assert.doesNotMatch(html,/用量明细沿用全会话口径/)
  }
})
test('R28-A 延迟用量与跨界副本按请求归属，一轮多次调用按输入量加权',async t=>{
  const {put,get}=await forkFiles(t)
  const [u,a]=turn(1),[v,b]=turn(2)
  const tool={type:'function_call',id:'tool',providerData:{conversationRequestId:'req-2',messageId:'call',
    rawUsage:{total_tokens:90,prompt_tokens:90,prompt_cache_hit_tokens:90,credit:0.17}}}
  await put('A',[u,a])
  const noUsage={...a,providerData:{conversationRequestId:'req-1'}}
  for(const late of [true,false]){
    await put('B',[u,late?noUsage:a,marker('A'),v,tool,{...a,id:'delayed'},{...tool,id:'copy'},b])
    const log=await get('B'),{added,inherited,total,issues}=log.branchUsage
    assert.deepEqual(issues,[])
    assert.equal(added.count,2)
    assert.equal(added.usage.credit,0.3)
    assert.equal(inherited.count,1)
    assert.equal(inherited.usage.total_tokens,15)
    assert.equal(total.usage.total_tokens,120)
    assert.match(render(log,'B'),/96\.0%<\/td><td>60\.0%<\/td><td>92\.7%/)
  }
})
test('R28-A 未新增、待记录、零积分和积分未知分开显示',async t=>{
  const {get,put}=await family(t)
  const empty=await get('E')
  assert.equal(empty.branchUsage.added.usage.total_tokens,0)
  assert.equal(empty.branchUsage.added.usage.credit,0)
  assert.match(render(empty,'E'),/缓存命中率<\/th><td>—<\/td>/)
  const [u,a]=turn(3)
  await put('E',[...turn(1),marker('A'),u])
  const pending=await get('E')
  assert.equal(pending.branchUsage.added.pending,true)
  assert.match(render(pending,'E'),/本支新增 待记录/)
  for(const credit of [0,undefined]){
    a.providerData.rawUsage.credit=credit
    await put('E',[...turn(1),marker('A'),u,a])
    const l=await get('E')
    assert.equal(l.branchUsage.added.usage.credit,credit??null)
    assert.equal(l.branchUsage.total.usage.total_tokens,30)
    assert.ok(render(l,'E').includes('积分</th><td>'+(credit===0?'0':'未知')+'</td>'))
  }
})
test('R28-A 缺标识、同一事件冲突、未匹配及跨界请求不强行计入',async t=>{
  const {get,put}=await family(t)
  const [u,a]=turn(3)
  const conflict=JSON.parse(JSON.stringify(a))
  conflict.providerData.rawUsage.total_tokens=999
  const missing={...a,providerData:{...a.providerData,messageId:null}}
  for(const rows of [[u,a,conflict],[u,missing],[u,turn(8)[1]],[{...u,providerData:turn(1)[0].providerData},a]]){
    await put('E',[...turn(1),marker('A'),...rows])
    const l=await get('E')
    assert.ok(l.branchUsage.issues.length)
    assert.equal(l.branchUsage.added.count,0)
    assert.match(render(l,'E'),/待核实[\s\S]*仅汇总可确认的调用/)
  }
})
test('R28-A 直接父缺失或循环不拆分，远端祖先缺失仍可计算本支',async t=>{
  const {get,put,file}=await family(t)
  await fsAuto.unlink(file('A'))
  assert.equal((await get('B')).branchUsage,undefined)
  assert.equal((await get('C')).branchUsage.added.count,1)
  await put('A',[...turn(1),marker('B')])
  assert.equal((await get('B')).branchUsage,undefined)
})

async function usageRows(f) {
  const [summary,details]=(await fsAuto.readFile(f.table,'utf8')).split('## 请求明细')
  const rows=summary.split('\n').filter(s=>s.startsWith('|')).map(s=>s.split('|').slice(1,-1).map(c=>c.trim()))
  assert.ok(rows.every(r=>r.length===2))
  return {values:Object.fromEntries(rows.slice(2)),details,summary}
}

test('R28-B 两列分组，首次新增、工具调用、加权命中率与重启增量',async t=>{
  const f=await branchFixture(t,...turn(1),marker('parent'))
  const before=await usageRows(f),stat=await fsAuto.stat(f.table)
  assert.equal(before.values['本支新增 Token'],'0')
  assert.equal(before.values['本支新增缓存命中率'],'—')
  assert.equal(before.values['继承 Token'],'15')
  const [u,a]=turn(2)
  const tool={type:'function_call',id:'extra',providerData:{conversationRequestId:'req-2',messageId:'x',
    rawUsage:{...a.providerData.rawUsage,total_tokens:90,prompt_tokens:90,prompt_cache_hit_tokens:90,credit:0.17}}}
  await fsAuto.appendFile(f.sourceFile,serialize([u,tool,a]))
  const scan=monitor({...f,since:Date.now()+1000,onError:e=>f.errors.push(e.message)})
  await scan();await scan()
  await f.verify()
  const {values,details}=await usageRows(f)
  assert.equal(values['本支新增 Token'],'105')
  assert.equal(values['本支新增积分'],'0.3')
  assert.equal(values['本支新增缓存命中率'],'96.0%')
  assert.equal(values['路径累计 Token'],'120')
  assert.equal(values['路径累计缓存命中率'],'92.7%')
  assert.equal(values['累计输入 Token'],'110')
  assert.ok(details.startsWith(before.details))
  assert.equal((await fsAuto.stat(f.table)).ino,stat.ino)
  const state=await f.data()
  assert.equal(state.usageFormat,2)
  assert.equal(state.usageGroups.added.count,2)
  assert.equal(state.digests,undefined)
  assert.doesNotMatch(JSON.stringify(state.usageGroups),/问题|答复|req-2/)
})

test('R28-B 久远补记单独或同批到达均能补入继承消耗，重复副本不重计',async t=>{
  for(const mixed of [false,true]){
    const f=await branchFixture(t,...turn(1),marker('parent'),...Array.from({length:135},(_,i)=>turn(i+2)).flat())
    const before=await f.text()
    const late={type:'function_call',id:'late',providerData:{...turn(1)[1].providerData,messageId:'late'}}
    assert.ok(!(await f.data()).cursor.recent.keys.includes('req-1'))
    await f.append('child',late,...(mixed?turn(137):[]))
    await f.verify()
    const {values}=await usageRows(f)
    assert.equal(values['继承 Token'],'30')
    assert.equal(values['本支新增 Token'],mixed?'2,040':'2,025')
    if(!mixed) assert.equal(await f.text(),before)
    await f.append('child',{...late,id:'copy'})
    await f.verify()
    assert.deepEqual((await usageRows(f)).values,values)
  }
})

test('R28-B 旧表按原格式修复，首次同步迁移，手改旧表保护两份文件',async t=>{
  for(const manual of [false,true]){
    const f=await branchFixture(t,...turn(1),marker('parent'),...turn(2))
    const old=await f.data()
    const legacy=require('../src/auto').documents(await read(f.sourceFile),title.title)[1]
    await fsAuto.writeFile(f.table,legacy)
    delete old.usageFormat
    delete old.usageGroups
    delete old.digests
    old.outputs=await require('../src/increment').outputs([f.file,f.table])
    old.summaryOffset=Buffer.byteLength(legacy.split('| 总消耗 Token')[0])
    await fsAuto.writeFile(f.local,JSON.stringify(old))
    const body=await f.text()
    await fsAuto.appendFile(f.file,'测试修改')
    const fixed=await repair(f,await f.check(),yes)
    assert.equal(fixed.result.status,'一致')
    assert.equal(await fsAuto.readFile(f.table,'utf8'),legacy)
    if(manual) await fsAuto.appendFile(f.table,'保留')
    await f.append('child',...turn(3))
    if(manual){
      assert.match(f.errors[0],/手动修改/)
      assert.equal(await f.text(),body)
      assert.equal(await fsAuto.readFile(f.table,'utf8'),legacy+'保留')
    } else {
      await f.verify()
      assert.equal((await usageRows(f)).values['本支新增 Token'],'30')
      assert.equal((await f.data()).usageFormat,2)
    }
  }
})
test('R28-B 区分待记录、部分字段缺失和同键冲突',async t=>{
  const [u,a]=turn(2)
  const noUsage={...a,providerData:{conversationRequestId:'req-2'}}
  const f=await branchFixture(t,...turn(1),marker('parent'),u,noUsage)
  assert.equal((await usageRows(f)).values['本支新增 Token'],'待记录')
  const late={type:'function_call',id:'late',providerData:{...a.providerData,rawUsage:{...a.providerData.rawUsage,credit:null}}}
  await f.append('child',late)
  await f.verify()
  const {values}=await usageRows(f)
  assert.equal(values['本支新增积分'],'未知')
  assert.equal(values['本支新增 Token'],'15')
  await f.append('child',{...late,providerData:a.providerData})
  await f.verify()
  const conflict=await usageRows(f)
  assert.match(conflict.summary,/待核实/)
  assert.equal(conflict.values['本支新增 Token'],'未知')
  assert.equal(conflict.values['路径累计 Token'],'15')
})

test('R28-B 用量表已写完但进度提交中断，重启全量核对后再续写不重计',async t=>{
  const f=await branchFixture(t,...turn(1),marker('parent'))
  const rename=fsAuto.rename
  let commits=0
  const mock=t.mock.method(fsAuto,'rename',async(from,to)=>{
    if(to===f.local && ++commits===2) throw Error('进度提交中断')
    return rename(from,to)
  })
  await f.append('child',...turn(2))
  mock.mock.restore()
  assert.deepEqual(f.errors.splice(0),['进度提交中断'])
  assert.ok((await f.data()).pending)
  const written=await fsAuto.readFile(f.table,'utf8')
  const restart=monitor({...f,since:Date.now()+1000,onError:e=>f.errors.push(e.message)})
  await restart();await restart()
  await f.verify()
  assert.equal((await f.data()).pending,undefined)
  assert.equal(await fsAuto.readFile(f.table,'utf8'),written)
  await fsAuto.appendFile(f.sourceFile,serialize(turn(3)))
  await restart();await restart()
  await f.verify()
  assert.equal((await usageRows(f)).values['路径累计 Token'],'45')
})

const {scanProject}=require('../src/projectUsage')
const projectView=require('../src/projectView')
async function usageProject(t) {
  const f=await fixture(t)
  const put=(name,...rows)=>fsAuto.writeFile(pathAuto.join(f.source,name+'.jsonl'),serialize([{cwd:f.root},...rows]))
  const scan=options=>scanProject({...f,...options})
  return {...f,put,scan}
}

test('R28-C 父子、兄弟、多次调用按复合标识去重；缺父仍保留继承调用',async t=>{
  const f=await usageProject(t)
  const first=turn(1),second=turn(2)
  const tool={...first[1],type:'function_call',providerData:{...first[1].providerData,messageId:'tool',
    rawUsage:{...first[1].providerData.rawUsage,credit:0.21,total_tokens:90,prompt_tokens:90,prompt_cache_hit_tokens:90}}}
  second[1].providerData.messageId=first[1].providerData.messageId
  await f.put('A',...first,tool)
  await f.put('B',...first,tool,marker('A'),...second)
  await f.put('E',...first,tool,marker('A'))
  const r=await f.scan()
  assert.deepEqual([r.raw,r.unique,r.duplicates,r.duplicateTokens],[7,3,4,210])
  assert.equal(r.usage.credit,0.47)
  assert.equal(r.usage.total_tokens,120)
  assert.match(projectView.render('demo',r),/92\.7%/)
  await fsAuto.unlink(pathAuto.join(f.source,'A.jsonl'))
  const orphan=await f.scan()
  assert.deepEqual(orphan.usage,r.usage)
  assert.equal(orphan.missingParents,1)
  assert.doesNotMatch(JSON.stringify(orphan),/问题|req-1|reply1/)
  await assert.rejects(fsAuto.stat(f.logs),{code:'ENOENT'})
})
test('R28-C 冲突整组排除，缺标识和未知积分不等于零，顺序无关',async t=>{
  const f=await usageProject(t),a=turn(1)[1],b=turn(1)[1],c=turn(2)[1],d=turn(3)[1]
  b.providerData.rawUsage.total_tokens=999
  delete c.providerData.messageId
  delete d.providerData.rawUsage.credit
  for(const [x,y] of [[a,b],[b,a]]){
    await f.put('a',x,c,d)
    await f.put('b',y,a)
    const r=await f.scan()
    assert.deepEqual([r.raw,r.unique,r.duplicates,r.excluded,r.missing,r.conflicts],[5,1,0,3,1,1])
    assert.equal(r.usage.credit,null)
    assert.equal(r.usage.total_tokens,15)
    assert.match(projectView.render('demo',r),/统计不完整/)
  }
})
test('R28-C 隔离其他项目和损坏记录，空白项目不虚报为零',async t=>{
  const f=await usageProject(t)
  await f.put('wrong',...turn(9),{cwd:f.library})
  await f.put('bad',...turn(8))
  await fsAuto.appendFile(pathAuto.join(f.source,'bad.jsonl'),'{')
  await fsAuto.writeFile(pathAuto.join(f.source,'empty.jsonl'),'')
  await fsAuto.writeFile(pathAuto.join(f.source,'unowned.jsonl'),serialize(turn(7)))
  await fsAuto.mkdir(pathAuto.join(f.source,'unsafe.jsonl'))
  await f.put('waiting',turn(1)[0])
  const r=await f.scan()
  assert.deepEqual([r.empty,r.skips.invalid,r.skips.ownership,r.skips.unsafe,r.incomplete],[1,1,2,1,1])
  assert.equal(r.usage.total_tokens,null)
  assert.match(projectView.render('demo',r),/没有可确认的调用/)
  await f.put('valid',...turn(1))
  assert.equal((await f.scan()).usage.total_tokens,15)
})
test('R28-C 取消及并发写入不能发布过期汇总',async t=>{
  const f=await usageProject(t)
  await f.put('a',...turn(1))
  await f.put('b',...turn(2))
  let ticks=0
  assert.equal(await f.scan({cancelled:()=>++ticks>=3}),undefined)
  await assert.rejects(f.scan({progress:()=>require('node:fs').appendFileSync(pathAuto.join(f.source,'a.jsonl'),' ')}),/发生变化/)
})
test('R28-C 状态栏、多项目选择、刷新取消和项目切换保护',async t=>{
  const {bar,mock,api,library,root,source}=await statusFixture(t)
  mock.pick='project'
  await bar.menu()
  assert.deepEqual(mock.actions,[['journal.projectUsage']])
  api.workspace.workspaceFolders.push({name:'other',uri:{scheme:'file',fsPath:source}})
  let receive,dispose,cancel=false,picks=0
  const errors=[],webview={onDidReceiveMessage(fn){receive=fn}}
  api.ProgressLocation={Notification:1}
  api.ViewColumn={Active:1}
  Object.assign(api.window,{
    showQuickPick(items){picks++;assert.equal(items.length,2);return items[0]},
    withProgress(opts,fn){assert.ok(opts.cancellable);return fn({report(){}},{isCancellationRequested:cancel})},
    createWebviewPanel(){return {webview,onDidDispose(fn){dispose=fn}}},
    showErrorMessage(s){errors.push(s)}
  })
  await projectView.openProject(api,library)
  assert.equal(picks,1)
  const before=webview.html
  assert.match(before,/去重后 Token<\/span><strong>30/)
  await fsAuto.appendFile(pathAuto.join(source,'b.jsonl'),serialize(turn(3)))
  cancel=true
  await receive('refresh')
  assert.equal(webview.html,before)
  cancel=false
  await receive('refresh')
  assert.match(webview.html,/去重后 Token<\/span><strong>45/)
  api.workspace.workspaceFolders.shift()
  await receive('refresh')
  assert.match(errors[0],/切换/)
  dispose()
  assert.ok(root)
})

async function navigationFixture(t,start='B',overrides={}) {
  const familyData=await family(t)
  const local=require('node:module').createRequire(require.resolve('../src/extension'))
  const state={created:0,warnings:[],errors:[]}
  const webview={onDidReceiveMessage(fn){state.action=fn},postMessage(m){state.reply=m}}
  const panel={webview,onDidDispose(fn){state.close=fn}}
  const vscode={ViewColumn:{Active:1},window:{
    createWebviewPanel(){state.created++;return panel},
    showWarningMessage:m=>state.warnings.push(m),showErrorMessage:m=>state.errors.push(m),
    showInformationMessage(){},showSaveDialog:async()=>({path:'demo.md'})
  },env:{clipboard:{writeText:v=>{state.clip=v}}},
  workspace:{fs:{writeFile:(_,v)=>{state.saved=v.toString()}}}}
  const exports={}
  const code=await fsAuto.readFile(require.resolve('../src/extension'),'utf8')
  require('node:vm').runInNewContext(code+'\nexports.open=open',{exports,Buffer,
    require:id=>id==='vscode'?vscode:id==='./fork'?{...local(id),...overrides}:local(id)})
  await exports.open(familyData.file(start),familyData.lib)
  const send=(type,revision,id,extra={})=>state.action({type,revision,id,...extra})
  return {...familyData,state,panel,webview,send}
}

test('R29-A 同一面板跳转父子与两类兄弟，返回恢复轮号、偏移和导出目标',async t=>{
  const {state,send,webview,get}=await navigationFixture(t)
  const path=[['C',2],['B',1],['E',1],['F',2],['A',2],['B',2]]
  let rev=1
  for(const [id,turnNo] of path){
    await send('related',rev)
    await send('jump',rev,id,{position:{turn:1,offset:87}})
    rev++
    assert.ok(webview.html.includes('id="turn-'+turnNo+'" data-turn="'+turnNo+'" tabindex="-1" class="user arrival"'))
    if(id==='E'||id==='F') assert.match(webview.html,/暂无新增对话/)
    await send('copy',rev)
    await send('save',rev)
    assert.equal(state.clip,markdown(await get(id)))
    assert.equal(state.saved,state.clip)
    assert.match(webview.html,/id="back"/)
  }
  for(const id of ['A','F','E','B','C','B']){
    await send('back',rev++)
    assert.match(webview.html,/"turn":1,"offset":87/)
    await send('copy',rev)
    assert.equal(state.clip,markdown(await get(id)))
  }
  assert.doesNotMatch(webview.html,/id="back"/)
  assert.equal(state.created,1)
  assert.deepEqual(state.errors,[])
  assert.deepEqual(state.warnings,[])
})
test('R29-A 仅允许当前关联列表，过期指令、文件替换或删除不影响当前页',async t=>{
  const {state,send,webview,file,put,get}=await navigationFixture(t)
  const original=webview.html
  await send('jump',1,'A')
  await send('related',1)
  await send('jump',1,'../A')
  await send('jump',0,'A')
  assert.equal(webview.html,original)
  await put('C',[title,...turn(1),marker('A'),...turn(4)])
  await send('jump',1,'C')
  await fsAuto.unlink(file('E'))
  await send('jump',1,'E')
  assert.equal(state.warnings.length,2)
  assert.equal(webview.html,original)
  await fsAuto.appendFile(file('A'),serialize([{type:'custom-title',customTitle:'更新后标题'}]))
  await send('jump',1,'A')
  assert.match(webview.html,/<h1>更新后标题<\/h1>/)
  await send('copy',1)
  assert.equal(state.clip,undefined)
  await send('copy',2)
  assert.equal(state.clip,markdown(await get('A')))
  await fsAuto.appendFile(file('A'),serialize(turn(7)))
  await send('refresh',2)
  assert.match(webview.html,/问题 7/)
  await send('back',3)
  await send('copySelection',4,null,{options:{mode:'added',role:'user'}})
  assert.match(state.clip,/问题 3/)
  assert.doesNotMatch(state.clip,/问题 1|问题 7|答复/)
})
test('R29-A 后点击优先，关闭面板后丢弃未完成结果',async t=>{
  let release
  const slow=new Promise(resolve=>{release=resolve})
  const real=require('../src/fork').destination
  const {state,send,webview,get}=await navigationFixture(t,'B',{destination:async(...args)=>{
    if(args[3].id==='C') await slow
    return real(...args)
  }})
  await send('related',1)
  const first=send('jump',1,'C')
  await send('jump',1,'A')
  release();await first
  await send('copy',2)
  assert.equal(state.clip,markdown(await get('A')))
  const before=webview.html
  const pending=send('back',2)
  state.close()
  await pending
  assert.equal(webview.html,before)
})
test('R29-A Webview 轮次锚点定位、快捷入口与返回按页面版本发消息',async t=>{
  const {get,find}=await family(t)
  const html=render(await get('B'),'B','abc',undefined,5,true,{back:true,marked:true,position:{turn:2,offset:9}})
  const make=top=>({nodes:[],appendChild(n){this.nodes.push(n)},focus(){},getBoundingClientRect(){return {top,bottom:42}}})
  const ids=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],make(150)]))
  ids['turn-2'].getBoundingClientRect=()=>({top:350})
  ids.relations.querySelector=()=>make(90)
  const sent=[],scroll=[]
  let receive
  const doc={getElementById:id=>ids[id],createElement:()=>make(0),querySelector:()=>make(0),
    querySelectorAll:()=>[{...make(-25),dataset:{turn:'1'}},{...make(500),dataset:{turn:'2'}}]}
  require('node:vm').runInNewContext(html.match(/<script nonce="abc">([\s\S]+)<\/script>/)[1],{
    acquireVsCodeApi:()=>({postMessage:m=>sent.push(m)}),document:doc,requestAnimationFrame:fn=>fn(),
    window:{addEventListener:(_,fn)=>{receive=fn},scrollBy:(_,y)=>scroll.push(y)}
  })
  assert.equal(scroll[0],309)
  ids.showRelations.onclick()
  ids.relations.ontoggle()
  receive({data:{type:'related',revision:5,data:await find('B')}})
  ids.relatedList.nodes[1].nodes[0].nodes[0].onclick()
  const jump=sent.at(-1)
  assert.equal(jump.type,'jump')
  assert.equal(jump.id,'A')
  assert.equal(jump.position.offset,75)
  ids.back.onclick()
  assert.equal(sent.at(-1).type,'back')
  assert.ok(sent.every(m=>m.revision===5))
})

const {shortIds,projectIds}=require('../src/identity')
const {chooseSession}=require('../src/history')
function historyPicker(folder,first=0) {
  const batches=[],warnings=[]
  let done,shown
  const loaded=new Promise(r=>{done=r}),visible=new Promise(r=>{shown=r})
  const picker={
    value:'',activeItems:[],selectedItems:[],
    show(){this.activeItems=[this.items[first]];shown()},
    dispose(){this.closed=true},
    onDidChangeValue(fn){this.change=fn},
    onDidAccept(fn){this.accept=fn},
    onDidHide(fn){this.hide=fn},
    set placeholder(value){
      batches.push({value,active:this.activeItems[0]?.id,items:this.items})
      if(!this.busy) done()
    }
  }
  const selected=chooseSession({createQuickPick:()=>picker,showWarningMessage:m=>warnings.push(m)},folder)
  return {batches,picker,loaded,visible,selected,warnings}
}

test('R29-B 按项目生成可区分前缀，覆盖嵌套和百个同前缀 ID',()=>{
  const ids=['a','ab','12345678','123456789','123456789a','abcdefghijk',
    ...Array.from({length:100},(_,i)=>'12345678Z'+i)]
  const short=shortIds(ids)
  assert.equal(short.get('abcdefghijk'),'abcdefgh')
  assert.equal(short.get('ab'),'ab')
  assert.equal(new Set(short.values()).size,ids.length)
  for(const id of ids) assert.ok(id.startsWith(short.get(id)))
})
test('R29-B 首批 20 条、保持选择、无正文、完整 ID 和缓存失效',async t=>{
  const {source}=await fixture(t)
  const ids=Array.from({length:23},(_,i)=>'12345678'+String(i).padStart(2,'0')+'-full')
  const file=id=>pathAuto.join(source,id+'.jsonl')
  for(const [i,id] of ids.entries()){
    const rows=[...(i===2?[]:[title]),...turn(1)]
    if(i) rows.push(marker(ids[0]))
    if(i>2) rows.push(...turn(2))
    await fsAuto.writeFile(file(id),serialize(rows))
    await fsAuto.utimes(file(id),1700000000+i,1700000000+i)
  }
  const fs=require('node:fs')
  const stream=t.mock.method(fs,'createReadStream')
  const h=historyPicker(source,4)
  await h.loaded
  assert.equal(h.batches.length,3)
  assert.equal(h.batches[1].items.filter(x=>x.label==='正在读取标题…').length,3)
  assert.equal(h.batches[2].active,ids[18])
  const items=h.picker.items
  assert.equal(items[0].id,ids[22])
  assert.match(items[0].detail,/父 1234567800 · 第 1 轮后分叉 · 新增 1 轮/)
  assert.match(items.at(-1).detail,/原会话 · 共 1 轮/)
  assert.equal(items.at(-3).label,'未命名会话')
  assert.match(items.at(-3).detail,/暂无新增/)
  assert.doesNotMatch(JSON.stringify(items),/问题 1|答复 1/)
  h.picker.value=ids[7];h.picker.change()
  const hit=h.picker.items.filter(x=>x.alwaysShow)
  assert.equal(hit.length,1)
  h.picker.selectedItems=hit;h.picker.accept()
  assert.equal(await h.selected,file(ids[7]))
  assert.equal(stream.mock.callCount(),23)
  const cached=historyPicker(source)
  await cached.loaded
  assert.equal(stream.mock.callCount(),23)
  cached.picker.hide()
  assert.equal(await cached.selected,undefined)
  await fsAuto.appendFile(file(ids[7]),serialize([{type:'custom-title',customTitle:'新标题'}]))
  await fsAuto.unlink(file(ids[8]))
  const fresh=historyPicker(source)
  await fresh.loaded
  assert.equal(stream.mock.callCount(),24)
  assert.equal(fresh.picker.items.find(x=>x.id===ids[7]).label,'新标题')
  assert.ok(!fresh.picker.items.some(x=>x.id===ids[8]))
  await fsAuto.unlink(file(ids[7]))
  fresh.picker.selectedItems=[fresh.picker.items.find(x=>x.id===ids[7])]
  fresh.picker.accept()
  assert.equal(await fresh.selected,undefined)
  assert.match(fresh.warnings[0],/移除/)
})
test('R29-B 关联会话、预览和历史列表在同前缀时显示一致',async t=>{
  const {file,put,get,find}=await family(t)
  const a='abcdefghX-1',b='abcdefghY-2'
  await put(a,[title,...turn(1),marker('A'),...turn(3)])
  await put(b,[title,...turn(1),marker('A')])
  const r=await find('A')
  const x=r.children.find(i=>i.id===a),y=r.children.find(i=>i.id===b)
  assert.equal(x.short,'abcdefghX')
  assert.equal(x.added,1)
  assert.equal(y.short,'abcdefghY')
  assert.equal(y.added,0)
  assert.equal(x.time,(await fsAuto.stat(file(a))).mtimeMs)
  const log=await get(a)
  log.branch.labels=await projectIds(file(a))
  assert.match(render(log,'a'),/已核实直接来源 · abcdefghX/)
  const h=historyPicker(pathAuto.dirname(file(a)))
  await h.loaded
  assert.ok(h.picker.items.find(i=>i.id===a).description.startsWith(x.short))
  h.picker.hide();await h.selected
})
test('R29-B 状态栏用项目内短 ID 辨认，悬停可查看完整 ID',async t=>{
  const {bar,mock,item,append,api}=await statusFixture(t)
  await append('abcdefghX-first',title,...turn(1))
  await append('abcdefghY-other',title,...turn(1))
  mock.id='abcdefghX-first'
  await bar.refresh()
  assert.match(item.tooltip,/会话 ID  abcdefghX-first/)
  assert.match(item.tooltip,/读书笔记 · abcdefghX/)
  let menuTitle
  api.window.showQuickPick=(_,o)=>{menuTitle=o.title}
  await bar.menu()
  assert.match(menuTitle,/abcdefghX$/)
})
test('R29-B 关闭历史选择器停止加载，项目间同 ID 不串缓存',async t=>{
  const one=await fixture(t),two=await fixture(t)
  for(const [f,name] of [[one,'项目甲'],[two,'项目乙']]){
    await fsAuto.writeFile(pathAuto.join(f.source,'same.jsonl'),serialize([{...title,title:name},...turn(1)]))
    const h=historyPicker(f.source)
    await h.loaded
    assert.equal(h.picker.items[0].label,name)
    h.picker.hide();await h.selected
  }
  await fsAuto.writeFile(pathAuto.join(one.source,'new.jsonl'),serialize([...turn(1)]))
  const stop=historyPicker(one.source)
  await stop.visible
  stop.picker.hide()
  assert.equal(await stop.selected,undefined)
  await new Promise(r=>setTimeout(r,25))
  assert.equal(stop.batches.length,1)
})

const manualTitle=customTitle=>({type:'custom-title',id:'reuse-title-event',customTitle})

async function verifyNamedPair(f,id,name) {
  const {sessionKey,readForSync,documents,forkLayout,titleOf}=require('../src/auto')
  const file=pathAuto.join(f.source,id+'.jsonl')
  const key=sessionKey(f.root,id+'.jsonl')
  const data=JSON.parse(await fsAuto.readFile(pathAuto.join(f.root,'会话日志','.state',key+'.json'),'utf8'))
  assert.equal(data.name,name)
  const log=await readForSync(file)
  assert.equal(data.title,titleOf(log))
  const expected=documents(log,log.title?titleOf(log):name,forkLayout(log,id,data.forkDigest))
  const {locate,details}=require('../src/session')
  const hit=await details(await locate([f.root],f.library,id))
  for(const [index,dir] of [f.logs,f.stats].entries()) {
    const target=pathAuto.join(dir,name+'.md')
    assert.ok((await fsAuto.readdir(dir)).includes(name+'.md'))
    assert.equal(hit.files[index],target)
    assert.equal(await fsAuto.readFile(target,'utf8'),expected[index])
  }
  assert.equal((await inspect({...f,file:hit.files[0]})).status,'一致')
  return data
}

test('R29-C 仅大小写改名后没有多余序号，重启正常增量续写',async t=>{
  const f=await branchFixture(t,...turn(1),marker('parent'),manualTitle('Alpha'))
  await f.append('child',manualTitle('alpha'))
  const state=await verifyNamedPair(f,'child','alpha')
  for(const dir of [f.logs,f.stats]) assert.deepEqual(await fsAuto.readdir(dir),['alpha.md'])
  await fsAuto.appendFile(f.sourceFile,serialize(turn(2)))
  const restart=monitor({...f,since:Date.now()+1000,onError:e=>f.errors.push(e.message)})
  await restart();await restart()
  const next=await verifyNamedPair(f,'child','alpha')
  assert.equal(next.digests,undefined)
  assert.equal(next.cursor.turns,2)
  assert.equal(next.forkDigest,state.forkDigest)
  assert.equal(next.usageGroups.added.count,1)
  assert.deepEqual(f.errors,[])
})

test('R29-C 采用本分支已有带序号文件名，同名兄弟及父会话不受影响',async t=>{
  const f=await fixture(t)
  const first=turn(1)
  await f.append('parent',title,...first,...turn(2))
  await f.append('child',title,...first,marker('parent'),...turn(3))
  await f.append('sibling',title,...first,marker('parent'))
  const original=await verifyNamedPair(f,'parent','读书笔记')
  await f.append('child',manualTitle('读书笔记 (2)'))
  const child=await verifyNamedPair(f,'child','读书笔记 (2)')
  assert.equal(child.title,'读书笔记 (2)')
  assert.deepEqual(await verifyNamedPair(f,'parent','读书笔记'),original)
  const sibling=await verifyNamedPair(f,'sibling','读书笔记 (3)')
  const source=pathAuto.join(f.source,'child.jsonl')
  const log=await readPreview(source),links=new Map()
  await related(source,log,f.library,undefined,links)
  await f.append('parent',manualTitle('新父名称'))
  const dest=await require('../src/fork').destination(source,log,f.library,links.get('parent'))
  assert.equal(dest.next.title,'新父名称')
  assert.deepEqual(await verifyNamedPair(f,'child','读书笔记 (2)'),child)
  assert.deepEqual(await verifyNamedPair(f,'sibling','读书笔记 (3)'),sibling)
  for(const dir of [f.logs,f.stats]) assert.equal((await fsAuto.readdir(dir)).length,3)
  assert.deepEqual(f.errors,[])
})

test('R29-C 无自动标题时清空自定义标题，回退首问并避开其他文件',async t=>{
  const f=await fixture(t)
  await f.append('child',...turn(1),marker('parent'),manualTitle('手选名称'))
  const other=pathAuto.join(f.stats,'问题 1 🌲.md')
  await fsAuto.writeFile(other,'用户文件')
  await f.append('child',manualTitle(''))
  await verifyNamedPair(f,'child','问题 1 🌲 (2)')
  assert.equal(await fsAuto.readFile(other,'utf8'),'用户文件')
  await f.append('child',...turn(2))
  assert.equal((await verifyNamedPair(f,'child','问题 1 🌲 (2)')).digests,undefined)
  await f.append('child',title)
  await verifyNamedPair(f,'child','读书笔记')
  assert.deepEqual(f.errors,[])
})

test('R29-C 旧版已回退状态标题但残留原名，续聊纠正，检查不误报一致',async t=>{
  const f=await fixture(t)
  await f.append('child',...turn(1),marker('parent'),manualTitle('残留标题'))
  const {sessionKey}=require('../src/auto')
  const file=pathAuto.join(f.logs,'残留标题.md')
  const local=pathAuto.join(f.root,'会话日志','.state',sessionKey(f.root,'child.jsonl')+'.json')
  const source=pathAuto.join(f.source,'child.jsonl')
  await fsAuto.appendFile(source,serialize([manualTitle('')]))
  const state=JSON.parse(await fsAuto.readFile(local,'utf8'))
  const stat=await fsAuto.stat(source)
  state.title='问题 1 🌲'
  state.sourceMark=stat.mtimeMs+':'+stat.size
  state.cursor=await require('../src/increment').checkpoint(source,stat,await read(source))
  await fsAuto.writeFile(local,JSON.stringify(state))
  assert.equal((await inspect({...f,file})).status,'无法确认')
  await f.append('child',...turn(2))
  await verifyNamedPair(f,'child','问题 1 🌲')
  await assert.rejects(fsAuto.stat(file),{code:'ENOENT'})
  assert.deepEqual(f.errors,[])
})

test('R29-C 同名内容不代表拥有目标，手改分支用量表时不迁移正文',async t=>{
  const f=await branchFixture(t,...turn(1),marker('parent'))
  const copy=pathAuto.join(f.logs,'其他.md')
  const original=await f.text()
  await fsAuto.writeFile(copy,original)
  await f.append('child',manualTitle('其他'))
  await verifyNamedPair(f,'child','其他 (2)')
  assert.equal(await fsAuto.readFile(copy,'utf8'),original)
  const table=pathAuto.join(f.stats,'其他 (2).md')
  const file=pathAuto.join(f.logs,'其他 (2).md')
  const before=await fsAuto.readFile(file,'utf8')
  await fsAuto.appendFile(table,'用户批注')
  await f.append('child',manualTitle('新分支'))
  assert.match(f.errors[0],/手动修改/)
  assert.equal(await fsAuto.readFile(file,'utf8'),before)
  assert.match(await fsAuto.readFile(table,'utf8'),/用户批注$/)
  await assert.rejects(fsAuto.stat(pathAuto.join(f.logs,'新分支.md')),{code:'ENOENT'})
})

async function lifecycle(t) {
  const f=await fixture(t)
  const base=pathAuto.join(f.root,'会话日志')
  const file=id=>pathAuto.join(f.source,id+'.jsonl')
  const raw=(id,...rows)=>fsAuto.appendFile(file(id),serialize(rows))
  let scan=f.scan
  const restart=()=>{scan=monitor({...f,since:Date.now()+5000,onError:e=>f.errors.push(e.message)})}
  const tick=async()=>{await scan();await scan();assert.deepEqual(f.errors,[])}
  const reset=()=>fsAuto.rm(base,{recursive:true})
  const absent=()=>assert.rejects(fsAuto.stat(base),{code:'ENOENT'})
  async function check(...ids) {
    const names=new Set(),records={}
    for(const id of ids) {
      const key=require('../src/auto').sessionKey(f.root,id+'.jsonl')
      const {name}=JSON.parse(await fsAuto.readFile(pathAuto.join(base,'.state',key+'.json'),'utf8'))
      records[id]=await verifyNamedPair(f,id,name)
      names.add(name)
    }
    assert.equal(names.size,ids.length)
    for(const dir of [f.logs,f.stats,pathAuto.join(base,'.state')])
      assert.equal((await fsAuto.readdir(dir)).length,ids.length)
    return records
  }
  return {...f,base,file,raw,restart,tick,reset,absent,check}
}

test('R30-A 删除目录后改时间、重写标题、重复回复、补记及截短历史均不重建',async t=>{
  const f=await lifecycle(t)
  const history=[...turn(1),marker('A'),...turn(3)]
  await f.raw('B',title,...history)
  await f.tick();await f.reset();await f.tick()
  const wait=async()=>{await f.tick();await f.absent()}
  await fsAuto.utimes(f.file('B'),1,1)
  await wait()
  for(const name of ['等长改名','更长一些的文件标题','短']){
    await fsAuto.writeFile(f.file('B'),serialize([{...title,title:name},...history]))
    await wait()
  }
  await f.raw('B',{...turn(3)[1],id:'copy'})
  await wait()
  await f.raw('B',{type:'function_call',providerData:{...turn(3)[1].providerData,messageId:'extra'}})
  await wait()
  await fsAuto.writeFile(f.file('B'),serialize([title,...turn(1),marker('A')]))
  await wait()
  await f.raw('B',...turn(4))
  await f.tick()
  const {B}=await f.check('B')
  assert.equal(B.cursor.turns,2)
  assert.equal(B.usageGroups.added.count,1)
  assert.equal(B.usageGroups.total.usage.total_tokens,30)
})

test('R30-A 同长度新请求可触发，换源整体重写先建立基准再续聊',async t=>{
  const f=await lifecycle(t)
  const history=n=>serialize([title,...turn(1),marker('A'),...turn(n)])
  await fsAuto.writeFile(f.file('B'),history(2))
  await f.tick();await f.reset()
  await fsAuto.writeFile(f.file('B'),history(3))
  await fsAuto.utimes(f.file('B'),1,1)
  await f.tick()
  assert.equal((await f.check('B')).B.cursor.turns,2)
  await f.reset()
  const other=pathAuto.join(f.source,'replacement.tmp')
  await fsAuto.writeFile(other,history(4))
  await fsAuto.rename(other,f.file('B'))
  await f.tick();await f.absent()
  await f.raw('B',...turn(5));await f.tick()
  assert.equal((await f.check('B')).B.cursor.turns,3)
})

test('R30-A 无请求 ID 的提问与回复分步追加，含重启时尚未回复',async t=>{
  const f=await lifecycle(t)
  await f.raw('B',title,ask,answer);await f.tick()
  for(const restart of [false,true]){
    await f.reset();await f.tick()
    await f.raw('B',answer);await f.tick();await f.absent()
    await f.raw('B',ask);await f.tick();await f.absent()
    if(restart){f.restart();await f.tick();await f.absent()}
    await f.raw('B',answer);await f.tick()
    assert.equal((await f.check('B')).B.cursor.turns,restart?3:2)
  }
})

test('R30-B 同名父子安装前 100 轮，双分支初始化、待回复、重启和增量续写',async t=>{
  const f=await lifecycle(t)
  const history=Array.from({length:100},(_,i)=>turn(i+1)).flat()
  await f.raw('A',title,...history)
  for(const id of ['B','E']) await f.raw(id,title,...history,marker('A'))
  f.restart();await f.tick();await f.absent()
  await Promise.all([f.raw('A',...turn(101)),f.raw('B',...turn(201))])
  await f.tick()
  const initial=await f.check('A','B')
  assert.equal(initial.A.cursor.turns,101)
  assert.equal(initial.B.cursor.turns,101)
  assert.equal(initial.B.usageGroups.inherited.count,100)
  await f.raw('B',turn(202)[0]);await f.tick()
  const oldBody=await fsAuto.readFile(pathAuto.join(f.logs,initial.B.name+'.md'),'utf8')
  assert.doesNotMatch(oldBody,/问题 202/)
  await f.raw('B',turn(202)[1]);await f.raw('A',...turn(102))
  f.restart();await f.tick()
  const next=await f.check('A','B')
  for(const s of Object.values(next)){
    assert.equal(s.cursor.turns,102)
    assert.equal(s.digests,undefined)
  }
  assert.equal(next.B.usageGroups.added.count,2)
  await f.raw('E',...turn(301));await f.tick()
  await f.check('A','B','E')
})

test('R30-B 多层继承、晚到分叉标记、立即续聊及重置后按分支独立恢复',async t=>{
  const f=await lifecycle(t)
  await f.raw('A',title,...turn(1),...turn(2))
  await f.raw('B',title,...turn(1),marker('A'),...turn(3))
  await f.raw('C',title,...turn(1),...turn(3))
  await f.tick()
  await f.raw('C',marker('B'));await f.tick()
  assert.equal((await f.check('A','B','C')).C.usageGroups.added.count,0)
  await f.reset()
  await f.raw('C',...turn(4));await f.tick()
  const {C}=await f.check('C')
  assert.equal(C.cursor.turns,3)
  assert.equal(C.usageGroups.inherited.count,2)
  assert.equal(C.usageGroups.added.count,1)
  await f.raw('A',manualTitle('只改名'));await f.raw('B',turn(5)[0]);await f.tick()
  await f.check('C')
  await f.raw('B',turn(5)[1]);await f.raw('C',...turn(6));await f.tick()
  assert.equal((await f.check('B','C')).C.digests,undefined)
  await f.reset();f.restart();await f.tick();await f.absent()
  await Promise.all([f.raw('B',...turn(7)),f.raw('C',...turn(8))])
  await f.tick()
  const both=await f.check('B','C')
  assert.equal(both.B.cursor.turns,4)
  assert.equal(both.C.cursor.turns,5)
})

test('R30-A 删除前已观察但未写入的回复，之后改名不复活，真正新回复不遗漏',async t=>{
  for(const immediate of [false,true]){
    const f=await lifecycle(t)
    await f.raw('B',title,...turn(1),marker('A'))
    await f.tick()
    await f.raw('B',...turn(2))
    await f.scan()
    await f.reset()
    if(!immediate){
      await f.tick()
      await f.raw('B',manualTitle('只改名'))
      await f.tick();await f.absent()
    }
    await f.raw('B',...turn(3))
    await f.tick()
    assert.equal((await f.check('B')).B.cursor.turns,3)
  }
})
