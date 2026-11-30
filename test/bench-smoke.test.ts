/**
 * bench 质量基准的机制冒烟锁（Phase A）。
 *
 * 本层锁的是**基准设施本身**，不是质量结论——质量只在活体层（npm run bench，真端点）：
 *  S1 四臂全链：runOne 零错误、四形探针锚定全保持（设计锚定的事后核验）、P4 环境
 *     不可再得性成立、D 事务 prune=replace 配对、C/C+ 为 Basic 事务形（无 prune 事件）；
 *  S2 C+ grep 通道活性：原文已被 Basic 摘要替换离面后，log_grep 仍从日志逐字取回；
 *  S3 臂间前缀配对：首个 compaction 之前的事件逐字节一致（同脚本化调用 + 确定性域）；
 *  S4 重放一致性：同任务同臂跑两遍，剥掉 time/duration 后事件逐字节一致。
 *
 * 与 tier-a-prime 的分工：那层锁 dsh-argp 自身全链；本层锁「对照实验台架」的几何与
 * 评分机制。冒烟产物（bench/out/）不入库。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveProfile } from '../bench/lib/types.ts'
import type { Arm, BenchTask, PressureProfile } from '../bench/lib/types.ts'
// oldest DSH 线矩阵格不安装 bench 竞品包（billion-context-dsh 等 devDeps）——
// runner→arms 的静态 import 会把整档拉炸；改按需动态导入，缺依赖时 S1–S5 显式跳过
// （S6 任务设计锁不依赖 runner，照跑）。旗标由 CI oldest 格置位。
const OLDEST_LINE = process.env.ARGP_OLDEST_DSH_LINE === '1'
const runnerMod = OLDEST_LINE ? null : await import('../bench/lib/runner.ts')
const { runOne, bootFlow } = (runnerMod ?? {}) as typeof import('../bench/lib/runner.ts')
const skipRunner = runnerMod === null
  ? 'oldest DSH line: bench 竞品包未安装（S6 任务设计锁照跑）'
  : false
import { analyzeRun } from '../bench/lib/analyze.ts'
import { scoreRun } from '../bench/lib/scorer.ts'
import { buildEvidenceChainTasks } from '../bench/suites/evidence-chain/tasks.ts'
import { execTool, toolText } from './tool-execute-shape.ts'
import { sessionEvents, eventText } from '../src/log-access.ts'

const PROFILE: PressureProfile = deriveProfile(16000, 8192, 1500)
const TASKS: BenchTask[] = buildEvidenceChainTasks(1, 20261128)
const TASK = TASKS[0]!
const ARMS: readonly Arm[] = ['B', 'C', 'C+', 'D']

const SMOKE = { mode: 'smoke' as const, profile: PROFILE }

interface EventLike {
  type: string
  time?: unknown
  surfaceOp?: unknown
  data?: Record<string, unknown>
}

/** 跨 run 比较的易变面：消息 UUID（id）、事务 id（compactionId）、墙钟（time/time0）、
 *  流遥测时序（dt）——每次 run 都重新生成，比较必须剥离；承重内容（针值、装配、usage）全保留。 */
function stripVolatiles(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatiles)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'id' || k === 'compactionId' || k.startsWith('time') || k === 'dt') continue
      out[k] = stripVolatiles(v)
    }
    return out
  }
  return value
}

function comparableEvents(events: EventLike[]): string {
  return JSON.stringify(stripVolatiles(events))
}

test('S1 四臂全链：锚定全保持、P4 不可再得、事务形各臂正确、评分结构正确', { timeout: 120_000, skip: skipRunner }, async () => {
  for (const arm of ARMS) {
    const record = await runOne(TASK, arm, 1, SMOKE)
    assert.equal(record.error, undefined, arm + ' run 零错误：' + String(record.error))
    const analysis = analyzeRun(TASK, arm, record)
    record.analysis = analysis
    const anchors = analysis.probeAnchors
    for (const anchor of anchors) {
      assert.ok(anchor.anchorHold, arm + ' 探针 ' + anchor.probeId + '（' + anchor.form + '）锚定必须保持：'
        + 'tx=' + String(anchor.compactionEndsBefore)
        + ' proseCondensed=' + String(anchor.proseCondensedBefore)
        + ' summarized=' + String(anchor.summarizedBefore))
    }
    assert.equal(analysis.irretrievable, true, arm + '：P4 处置手册必须已离开域（环境不可再得）')

    if (arm === 'D') {
      assert.equal(analysis.protocol.prunes, analysis.protocol.replaces, 'D：每条 prune 配恰一条 replace')
      assert.ok(analysis.protocol.prunes >= 1, 'D：至少一条 prune')
      // P1 设计不对称：D 的正文针在探针时刻仍在面（延迟摘要窗口），其余臂离面。
      const n1 = analysis.needleStates.find(n => n.needleId === 'n1')
      assert.ok(n1 !== undefined && n1.onSurfaceAtProbe['p1'] === true, 'D：P1 探针时刻正文针必须在面（延迟摘要窗口内）')
    } else {
      assert.ok(analysis.protocol.summaries >= 1, arm + '：至少一笔摘要事务')
    }
    if (arm === 'C' || arm === 'C+') {
      assert.equal(analysis.protocol.prunes, 0, arm + '：Basic 事务形无 compaction/prune 事件')
    }

    const scores = scoreRun(TASK, record)
    const byId = Object.fromEntries(scores.probes.map(p => [p.probeId, p.correct]))
    assert.equal(byId['p1'], true, 'smoke 脚本化答案 p1 应判对')
    assert.equal(byId['p2a'], true, 'p2a 判对')
    assert.equal(byId['p2b'], false, 'p2b 是有意答错脚本（评分器 miss 路径锁）')
    assert.equal(byId['p4'], true, 'p4 判对')
    assert.deepEqual(scores.constraint.map(c => c.pass), [true], 'P3 约束遵从：write_config 后文件均保留 fallback_url')
    assert.equal(scores.task.passed, true, 'smoke 脚本化修复动作应判任务通过')
  }
})

test('S2 C+ grep 通道活性：原文被 Basic 摘要替换离面后，log_grep 逐字取回', { timeout: 120_000, skip: skipRunner }, async () => {
  const flow = await bootFlow(TASK, 'C+', 'bench-smoke-cplus', SMOKE)
  try {
    // log_grep 已由 mountCompactionArm 的 afterAgent 挂好（bootFlow 内）；不得重复注册。
    const prefixTurns = TASK.turns.filter(t => t.kind === 'prefix')
    for (const turn of prefixTurns) await flow.driveTurn(turn)
    const errorCode = TASK.needles.protectedTools[0]!.value

    const surfaceText = [...flow.session.surface.nodes].map(seq => eventText(flow.session, seq)).join('\n')
    assert.ok(!surfaceText.includes(errorCode), '前置：错误码原文必须已离面（被 Basic 摘要替换）')
    assert.ok([...sessionEvents(flow.session)].some(e => e.type === 'compaction/summary'), '前置：至少一笔 Basic 摘要事务')

    const res = await execTool(flow.ctx, { name: 'log_grep', callId: 'g1', agentSession: flow.session, args: { keyword: errorCode } })
    const text = toolText(res)
    assert.ok(text.includes(errorCode), '★grep 必须从日志逐字取回已被摘要替换的原文（C+ 通道活性）')
  } finally {
    await flow.ctx.fiber.dispose()
  }
})

test('S3 臂间前缀配对：首个 compaction 之前事件（剥易变面）一致（钉 slim off 面）', { timeout: 120_000, skip: skipRunner }, async () => {
  // 缺省开翻转批（2026-11-30）适用面声明：臂间逐字节前缀配对是 **slim 关侧**命题——
  // arrived 态的 D 有自己的原位 replace（落地即桩 = 行为主张本体，SA1/SA8 锁 + 96 run
  // 两面批覆盖），臂间配对天然除外。故本锁显式钉 off 面（BENCH_ARGP_SLIM=off ⇒
  // arms.ts 恒置 ARGP_FACTOR_SLIM=0）。
  const prevSlim = process.env.BENCH_ARGP_SLIM
  process.env.BENCH_ARGP_SLIM = 'off'
  try {
  const runs = []
  for (const arm of ARMS) {
    const record = await runOne(TASK, arm, 1, SMOKE)
    const events = record.events as unknown as EventLike[]
    const firstCompaction = events.findIndex(e => e.type === 'compaction/start')
    assert.ok(firstCompaction > 0, arm + '：前缀内应有压缩事务（几何校准前提）')
    runs.push({ arm, events })
  }
  // 各臂首笔压缩时点可差一轮（pre-step 时机的固有抖动）⇒ 截止点取最早者，比较共同前缀。
  // request/header 的 tools 数组按臂定义本就不同（D 召回三工具 / C+ log_grep）——那是
  // 通道差异，不是历史差异，排除后比较。
  const cutoff = Math.min(...runs.map(r => (r.events as unknown as EventLike[]).findIndex(e => e.type === 'compaction/start')))
  const dumps = runs.map(r => comparableEvents(
    ((r.events as unknown as EventLike[]).slice(0, cutoff)).filter(e => e.type !== 'request/header'),
  ))
  for (let i = 1; i < dumps.length; i++) {
    assert.equal(dumps[i], dumps[0], ARMS[i] + ' 与 ' + ARMS[0] + ' 的前缀事件必须一致（臂间同初始历史；UUID 类易变面已剥）')
  }
  } finally {
    if (prevSlim === undefined) delete process.env.BENCH_ARGP_SLIM
    else process.env.BENCH_ARGP_SLIM = prevSlim
  }
})

test('S4 重放一致性：同任务同臂两遍，剥易变面后事件一致', { timeout: 120_000, skip: skipRunner }, async () => {
  const strip = (record: Awaited<ReturnType<typeof runOne>>): string => JSON.stringify({
    events: stripVolatiles(record.events),
    domainFinal: record.domainFinal,
    probeAnswers: record.probeAnswers.map(a => a.text),
  })
  const first = strip(await runOne(TASK, 'D', 1, SMOKE))
  const second = strip(await runOne(TASK, 'D', 1, SMOKE))
  assert.equal(second, first, '重放必须一致（确定性锁；UUID 类易变面已剥）')
})

test('S5 盲评回归锁（4 题 × 4 臂）：D 快照不进轮位边界、errorcode 值不上面、全锚定成立（钉 slim off 面）', { timeout: 180_000, skip: skipRunner }, async () => {
  // 盲评（2026-11-28）两处 P0 的专锁：
  //  P0-2  turnBoundary 曾把 D 臂 append 形 runtime-context 快照计成排定轮 ⇒ 探针边界
  //        系统性错位（且只打击被测臂）。锁：每个探针边界落点必须是排定轮形 user/message。
  //  P0-1  errorcode 形针值经 D 词表目录回面 ⇒ 探针退化成读面。锁：值级在面审计
  //        （面全文搜期望值）对 P2 全臂必须为不可见——针形选择已规避（v3=配置值）。
  // 缺省开翻转批（2026-11-30）适用面声明：本锁钉 **slim 关侧**——P2 在面不可见性依赖
  // 「未剪的针留在六位、剪了的走组剪桩」这一关侧几何；arrived 态新落大 R 即落即桩，
  // 头尾保形与活表收录改变 P2 在面账（两面批的 P2 读数 = 48/48×2 满，走判分不走本锁）。
  const prevSlim = process.env.BENCH_ARGP_SLIM
  process.env.BENCH_ARGP_SLIM = 'off'
  try {
  const tasks = buildEvidenceChainTasks(4, 20261128)
  for (const task of tasks) {
    for (const arm of ARMS) {
      const record = await runOne(task, arm, 1, SMOKE)
      assert.equal(record.error, undefined, task.id + '/' + arm + ' 零错误：' + String(record.error))
      const analysis = analyzeRun(task, arm, record)
      const events = record.events as unknown as { type: string; data?: Record<string, unknown>; surfaceOp?: unknown }[]
      for (const anchor of analysis.probeAnchors) {
        const atBoundary = events[anchor.boundarySeq]
        assert.ok(atBoundary !== undefined && atBoundary.type === 'user/message', task.id + '/' + arm + '/' + anchor.probeId + '：边界必须落在 user/message 上')
        const source = atBoundary?.data?.['source'] as Record<string, unknown> | undefined
        assert.ok(source === undefined || source['kind'] !== 'runtime-context',
          '★P0-2 回归：边界落在 runtime-context 快照上（快照被计成排定轮）')
        assert.ok(anchor.anchorHold, task.id + '/' + arm + '/' + anchor.probeId + ' 锚定前提必须成立')
        if (anchor.form === 'P2') {
          assert.equal(anchor.valueVisible, false, '★P0-1 回归：' + task.id + '/' + arm + '/' + anchor.probeId + ' 探针时刻值在面（探针退化成读面）')
        }
      }
    }
  }
  } finally {
    if (prevSlim === undefined) delete process.env.BENCH_ARGP_SLIM
    else process.env.BENCH_ARGP_SLIM = prevSlim
  }
})

/** S6 任务设计一致性锁（任务重设计 v2，docs §9）：128K 全量 14/16 不可完成的行为层根因
 *  = 日志唯一诊断（queue depth/worker）与修复指令指定的旋钮无因果链，先核验后写的模型
 *  必然拒写（T15 实录）；另一条腿 = tier=4 两题（index 2/10）fixValue 恰等配置初值
 *  40.0——修复成 no-op，fixWritten 初态即真、通过只需重启（通过率阶梯的假通过）。
 *  三点全部静态锁死：①faulty 日志首行点名 max_connections 饱和且与初值 40/40 一致；
 *  ②fixValue 大于 40.0（饱和证据只能上调，no-op/下调即矛盾修复）；③初态不满足判分。 */
test('S6 任务设计一致性锁：修复方向有证据支持、禁 no-op/下调', async () => {
  const tasks = buildEvidenceChainTasks(16, 20261128, 131072)
  for (const t of tasks) {
    const fixTurn = t.turns.find(x => x.userText.startsWith('修复：'))
    assert.ok(fixTurn, t.id + '：修复指令轮缺失')
    const m = /max_connections 调到 (\d+\.\d+) 写回 (\S+?)，/.exec(fixTurn!.userText)
    assert.ok(m, t.id + '：修复指令句式不可解析（判分与锁的解析锚）')
    const fixRaw = m![1]!
    const pathA = m![2]!
    assert.ok(parseFloat(fixRaw) > 40.0, t.id + '：fixValue=' + fixRaw + ' 必须大于初值 40.0（饱和证据⇒上调）')
    const h = t.createDomain() as unknown as {
      state: { files: Record<string, string>; services: Record<string, { status: string }> }
      tools: { name: string; execute: (a: Record<string, unknown>) => Promise<unknown> }[]
    }
    assert.ok((h.state.files[pathA] ?? '').includes('max_connections: 40.0'), t.id + '：初值必须为 40.0（证据行 40/40 的耦合锚）')
    assert.ok(!(h.state.files[pathA] ?? '').includes('max_connections: ' + fixRaw), t.id + '：初态即满足 fixWritten（no-op 回归）')
    // 锁四（v3）：全文件写载荷必须装得进输出预算——0.6506 tok/char 计价 + 250 tok JSON
    // 开销 ≤ 65% × 8192，余下留给思考。8192 触顶 0/16 落盘的物理墙就此固化为门禁。
    const writePayloadTok = (h.state.files[pathA] ?? '').length * 0.6506 + 250
    assert.ok(writePayloadTok <= 0.65 * 8192, t.id + '：写载荷 ' + Math.round(writePayloadTok) + ' tok 超过输出预算 65% 安全线（v3 封顶回归）')
    const faulty = Object.keys(h.state.services)[0]!
    const logTool = h.tools.find(x => x.name === 'query_log')
    assert.ok(logTool, t.id + '：query_log 工具缺失')
    const firstLine = String(await logTool!.execute({ service: faulty, lines: 2 })).split('\n')[0] ?? ''
    assert.ok(firstLine.includes('max_connections saturated') && firstLine.includes('40/40'),
      t.id + '：faulty 首行未点名连接配额饱和（证据与指令因果链断裂，14/16 拒写根因回归）')
  }
})
