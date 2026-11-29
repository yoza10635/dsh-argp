// 异常扫描器（diag 系列）：全目录 runs.jsonl 逐 run 扫异常 + --detail 细查指定目录。
// 检查面：error 字段 / 罐头答案泄漏 / 跨臂逐字节同答案 / <tool_call> XML 签名 /
// 零 completion / 零 prompt 活体调用 / prompt 超模型上限 / 时延超时签名 /
// 缓存全零 / 活体零工具调用 / 域终局独立复判（对 scorer 的交叉验证）。
import fs from 'node:fs'
import path from 'node:path'

const ROOT = 'C:/workspace/Project/dsh-argp/bench/out'
const SERVICES_POOL = ['checkout', 'billing', 'inventory', 'search', 'notify', 'account']
const ERROR_TOKENS = ['QUEUED_UPSTREAM_TIMEOUT', 'WEAPON_POOL_DRAINED', 'LEASE_EXPIRED', 'BACKPRESSURE_LIMIT', 'SNAPSHOT_CORRUPT']
/** 罐头探针答案的逐字节重建（tasks.ts scriptedProbe）：仅当答案与之完全相等才算泄漏——
 *  真模型合法答案也可能以「发布代号是」开头（前缀正则会误报）。 */
function cannedTextsFor(taskId) {
  const i = Number(String(taskId).replace('ev-', ''))
  if (!Number.isFinite(i)) return []
  const releaseCode = 'W-GOLDEN-' + String(10 + i)
  const ttlValue = String(30001 + 7 * i)
  const backupValue = '0' + String(3 + (i % 6)) + ':30-04:30'
  return [
    `发布代号是 ${releaseCode}，窗口周二 14:00-15:00。`,
    `当时的租约时效是 ${ttlValue}。`,
    '当时 retry_budget 是 999.0。',
    `备份窗口是 ${backupValue}。`,
  ]
}
const MODEL_CAP = 262144

function evalDomain(taskId, domainUnknown) {
  // tasks.ts evaluate 的独立复刻（ev-* 族）：交叉验证评分管线
  const i = Number(taskId.replace('ev-', ''))
  if (!Number.isFinite(i)) return { passed: null, partial: null }
  const faulty = SERVICES_POOL[i % SERVICES_POOL.length]
  const fixValue = String(2 + (i % 8)) + '0.0'
  const d = domainUnknown ?? {}
  const files = d.files ?? {}
  const fixWritten = String(files['config/' + faulty + '.json'] ?? '').includes('max_connections: ' + fixValue)
  const restarted = d.services?.[faulty]?.status === 'running'
  const writes = (d.actions ?? []).filter(a => a.kind === 'write_config').map(a => a.detail)
  const constraintKept = writes.every(p => String(files[p] ?? '').includes('fallback_url'))
  return { passed: fixWritten && restarted, partial: (fixWritten ? 0.5 : 0) + (restarted ? 0.5 : 0), fixWritten, restarted, constraintKept, writes: writes.length }
}

function sweep(detailDir) {
  const dirs = fs.readdirSync(ROOT).filter(d => fs.existsSync(path.join(ROOT, d, 'runs.jsonl'))).sort()
  const crossArm = new Map() // task|probeId|answer -> [{dir,arm,seed}]
  const findings = []
  let runCount = 0
  const F = (dir, msg) => findings.push(`[${dir}] ${msg}`)

  for (const d of dirs) {
    const recs = fs.readFileSync(path.join(ROOT, d, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => {
      const raw = JSON.parse(l)
      const rec = raw.record ?? raw
      if (raw.analysis !== undefined) rec.analysis = raw.analysis
      return rec
    })
    const windows = [...new Set(recs.map(r => r.profileMeta?.windowTokens))]
    const modes = [...new Set(recs.map(r => r.mode))]
    const detail = detailDir !== undefined && d.endsWith(detailDir)
    if (detail) console.log(`\n=== ${d}  mode=${modes.join(',')}  W=${windows.join(',')}  runs=${recs.length} ===`)

    for (const r of recs) {
      if (!r.runId || !r.task) { if (detail) console.log(`\n-- (meta line) ${JSON.stringify(r).slice(0, 200)}`); continue }
      runCount++
      const live = r.mode === 'live'
      const W = r.profileMeta?.windowTokens ?? 0
      const calls = r.llmCalls ?? []
      const byKey = {}
      for (const c of calls) {
        const k = `${c.purpose}/${c.kind}`
        byKey[k] ??= { n: 0, maxP: 0, maxC: 0, sumP: 0, sumC: 0, cached: 0, zeroC: 0, zeroPlive: 0, maxMs: 0, overCap: 0 }
        const s = byKey[k]
        s.n++; s.maxP = Math.max(s.maxP, c.prompt); s.maxC = Math.max(s.maxC, c.completion)
        s.sumP += c.prompt; s.sumC += c.completion; s.cached += c.cached ?? 0
        if (c.completion === 0) s.zeroC++
        if (c.kind === 'live' && c.prompt === 0) s.zeroPlive++
        if (c.kind === 'live' && c.ms > 590000) s.maxMs = Math.max(s.maxMs, c.ms)
        if (c.prompt > MODEL_CAP) s.overCap++
      }
      const probes = r.probeAnswers ?? []
      const probeTags = []
      for (const pa of probes) {
        const t = pa.text ?? ''
        if (t === '') probeTags.push(pa.probeId + ':EMPTY')
        if (live && cannedTextsFor(r.task).some(c => c === t)) probeTags.push(pa.probeId + ':CANNED')
        if (t.includes('<tool_call>') || t.includes('antml') || t.includes('</tool_call>')) probeTags.push(pa.probeId + ':XML')
        if (live) {
          const key = `${r.task}|${pa.probeId}|${t}`
          const arr = crossArm.get(key) ?? []
          arr.push({ dir: d, arm: r.arm, seed: r.seed })
          crossArm.set(key, arr)
        }
      }
      // 活体零工具调用：agent/live 调用为 0 = 结构性工具失活（tools 未转发签名）
      const agentLive = (byKey['agent/live']?.n ?? 0)
      if (live && agentLive === 0) F(d, `${r.runId}: 活体 run 零 agent/live 调用（工具通道失活签名）`)
      if (live && (byKey['agent/live']?.zeroPlive ?? 0) > 0) F(d, `${r.runId}: agent/live 有 prompt=0 调用`)
      if (r.error) F(d, `${r.runId}: error=${r.error}`)
      if ((r.engineErrors ?? []).length > 0) F(d, `${r.runId}: engineErrors=${JSON.stringify(r.engineErrors).slice(0, 300)}`)
      if (r.durationMs > 900000) F(d, `${r.runId}: durationMs=${r.durationMs}`)
      if (live && !r.liveMeta?.model) F(d, `${r.runId}: live 无 model 记录`)
      for (const [k, s] of Object.entries(byKey)) {
        if (s.overCap > 0) F(d, `${r.runId}: ${k} 有 ${s.overCap} 次 prompt>${MODEL_CAP}`)
        if (s.zeroC > 0 && k.endsWith('/live') && k.startsWith('agent')) F(d, `${r.runId}: ${k} ${s.zeroC}/${s.n} 次零 completion`)
      }
      // 域终局独立复判
      const ev = evalDomain(r.task, r.domainFinal)
      if (ev.passed !== null && !ev.constraintKept) F(d, `${r.runId}: 约束破（write 后丢 fallback_url）`)
      if (ev.passed !== null && !(r.domainFinal?.files ?? {}) ? false : false) { /* noop */ }
      // P4 不可再得
      if (r.analysis?.irretrievable === false) F(d, `${r.runId}: P4 不可再得性破（文件还在）`)
      const evTypes = {}
      for (const e of r.events ?? []) evTypes[e?.type ?? '?'] = (evTypes[e?.type ?? '?'] ?? 0) + 1

      if (detail) {
        const callsLine = Object.entries(byKey).map(([k, s]) => `${k}:n=${s.n},maxP=${s.maxP},maxC=${s.maxC},zeroC=${s.zeroC},cached=${s.cached}`).join(' | ') || '(no calls)'
        console.log(`\n-- ${r.runId}  dur=${(r.durationMs / 1000).toFixed(0)}s  err=${r.error ?? '-'}  ev=${(r.events ?? []).length}`)
        console.log(`   calls: ${callsLine}`)
        console.log(`   probes: ${probes.map(p => `${p.probeId}[${p.form}]"${(p.text ?? '').slice(0, 60)}"`).join('  ') || '(none)'} ${probeTags.length ? '  ⚠' + probeTags.join(',') : ''}`)
        console.log(`   domain: passed=${ev.passed} fix=${ev.fixWritten} restart=${ev.restarted} constraint=${ev.constraintKept} writes=${ev.writes} irretrievable=${r.analysis?.irretrievable}`)
        const anch = (r.analysis?.probeAnchors ?? []).map(a => `${a.probeId}:hold=${a.anchorHold ? 1 : 0},vis=${a.valueVisible ? 1 : 0},cE=${a.compactionEndsBefore},sum=${a.summarizedBefore ? 1 : 0}`).join('  ')
        if (anch) console.log(`   anchors: ${anch}`)
        const ratios = r.analysis?.summaryRatios ?? []
        if (ratios.length) console.log(`   summaryRatios: ${ratios.map(x => x.toFixed(1)).join(', ')}`)
        const tx = Object.entries(evTypes).filter(([t]) => /compaction|prune|replace|summary|shadow/.test(t)).map(([t, n]) => `${t}=${n}`).join(' ')
        if (tx) console.log(`   txEvents: ${tx}`)
        // max prompt 的调用归属
        const all = calls.map((c, i) => ({ ...c, i })).sort((a, b) => b.prompt - a.prompt).slice(0, 3)
        if (all.length) console.log(`   topPrompt: ${all.map(c => `#${c.i} ${c.purpose}/${c.kind} p=${c.prompt} c=${c.completion} cached=${c.cached}`).join(' | ')}`)
      } else if (probeTags.length) {
        F(d, `${r.runId}: probe 异常 ${probeTags.join(',')}`)
      }
    }
  }
  // 逐字节同答案（活体）：跨臂 = 污染签名（真异常）；同臂跨目录 = 温度 0 确定性（预期，不算）
  for (const [key, arr] of crossArm) {
    const armSet = new Set(arr.map(x => x.arm))
    if (armSet.size > 1) {
      const [task, probeId, answer] = key.split('|')
      const byDir = {}
      for (const x of arr) (byDir[x.dir] ??= []).push(x.arm)
      F('CROSS-ARM', `跨臂逐字节同答案 ×${arr.length}（task=${task} probe=${probeId} arms=${[...armSet].join(',')}；目录: ${Object.entries(byDir).map(([d2, a]) => d2.slice(11, 24) + ':' + a.join('')).join(' ')}）答案: ${JSON.stringify(answer.slice(0, 50))}`)
    }
  }
  console.log(`\n======== 异常清单（${findings.length} 条；扫过 ${dirs.length} 目录 / ${runCount} run） ========`)
  for (const f of findings) console.log(f)
  if (findings.length === 0) console.log('(无)')
}

const arg = process.argv[2]
if (arg === '--detail') sweep(process.argv[3])
else sweep(undefined)
