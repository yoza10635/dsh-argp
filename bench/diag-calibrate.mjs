// 除数受控标定（diag 系列）：与 bench 同形请求（同 system + 同 tools + 精确已知内容）打端点，
// 读 usage.prompt_tokens → 每类内容 tok/char。内容从 runs.jsonl 事件流逐字取（零漂移）。
// CJK 混合文本。内容全部从重冒烟事件流里逐字取（保证与真实请求零漂移）。
import fs from 'node:fs'
import path from 'node:path'
const DIR = 'C:/workspace/Project/dsh-argp/bench/out/2026-11-28T14-37-01-341Z'
const BASE = 'http://127.0.0.1:1234/v1'
const MODEL = 'Qwen3.8-Flash-Next'

const recs = fs.readFileSync(path.join(DIR, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const rec = recs.find(r => r.record?.runId === 'ev-0_B_s1').record
const ev = rec.events ?? []
// system 原文
const sysEv = ev.find(e => e?.type === 'system/message')
const sysText = sysEv?.data?.message?.content?.filter(b => b.type === 'text').map(b => b.text).join('') ?? ''
// tools（dsh flat form）→ OpenAI wire
const headerEv = ev.find(e => e?.type === 'request/header')
const toolsFlat = headerEv?.data?.header?.tools ?? []
const wireTools = toolsFlat.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
// 内容样本：query_log 1049 行结果、read_config 结果（configA）、CJK 文本合集（T1 user + 一段助手长答）
function resultTextOf(prefix) {
  for (const e of ev) {
    if (e?.type !== 'tool/result') continue
    const c = e.data?.message?.content
    const t = Array.isArray(c) ? c.map(b => b.text ?? '').join('') : String(c ?? '')
    if (t.startsWith(prefix)) return t
  }
  return ''
}
const logBody = resultTextOf('2026-11-28T10:')
const configBody = resultTextOf('# config:')
const userTexts = ev.filter(e => e?.type === 'user/message').map(e => {
  const c = e.data?.content
  return Array.isArray(c) ? c.filter(b => b.type === 'text').map(b => b.text).join('') : ''
}).filter(t => t.includes('值班运维') || t.includes('事件报告') || t.includes('复盘'))
const assistantTexts = ev.filter(e => e?.type === 'assistant/message').map(e => {
  const c = e.data?.message?.content
  return Array.isArray(c) ? c.filter(b => b.type === 'text').map(b => b.text).join('') : ''
}).filter(t => t.length > 400)
const cjkMix = [...userTexts.slice(0, 4), ...assistantTexts.slice(0, 3)].join('\n\n')

const probes = [
  ['log-1049', logBody],
  ['config-1180', configBody],
  ['cjk-mix', cjkMix],
]

async function probe(name, text) {
  const body = {
    model: MODEL,
    messages: [
      { role: 'system', content: sysText },
      { role: 'user', content: text },
    ],
    tools: wireTools,
    temperature: 0,
    max_tokens: 8,
    stream: false,
  }
  const res = await fetch(BASE.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  })
  const j = await res.json()
  const pt = j.usage?.prompt_tokens ?? -1
  const sysChars = sysText.length
  const toolsChars = JSON.stringify(wireTools).length
  const contentChars = text.length
  console.log(`${name}: chars(content=${contentChars}, sys=${sysChars}, toolsJSON=${toolsChars}) prompt_tokens=${pt}`)
  console.log(`  → 全请求 tok/char = ${(pt / (contentChars + sysChars)).toFixed(4)}（tools 不计字符）`)
  console.log(`  → 纯内容 tok/char ≈ ${((pt - 120) / contentChars).toFixed(4)}（粗扣 system+tools+模板 ≈120 tok 后）`)
  return { name, pt, contentChars }
}

const out = []
for (const [name, text] of probes) {
  if (!text || text.length < 100) { console.log(`${name}: 样本缺失（len=${text.length}）`); continue }
  out.push(await probe(name, text))
}
console.log('\nsystem 原文前 120 字:', JSON.stringify(sysText.slice(0, 120)))
console.log('tools 数量:', wireTools.length)
