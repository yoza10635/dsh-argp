/**
 * 大原子原位瘦身（clip-hygiene 落地案，in-place-slim.ts）契约测试——真
 * Session + ArgpEngine 宿主（factor-clip.test.ts 同款），正控走**宿主原生完整加载链**
 * （factor-v4-reload.test.ts 同款入口）。
 *
 * 背景一句话：D-clip 3v3 实锤检查点承载形的逐桩 handle 绑定泄漏内部标签命名空间
 * （`rel:` 路径发明 25/25），主案改回宿主 pruner 的**原位形**——对大 R 就地头尾剪，
 * 桩文本无内部命名空间（无 handle/无标签；**FAC-50 红线收窄**：工具名级找回提示
 * `recall_history`/`search_history` 为归因桩必备——#11 实锤无提示桩被读成不可逆
 * 截断，公开工具名不属私有命名空间），双栖靠 addPruned + 账本活表
 * （不靠桩内文本）。旗标两态（ARGP_FACTOR_SLIM，**缺省开**——2026-11-30 缺省开翻转批，
 * D 两面批定谳后翻档）；**FAC-50（2026-12-23）叠行闸**：本文件全部 arrived 用例经
 * makeSlimEngine 装臂（行挂载=C 态：统一宿主形 8192/4096/1024、一视同仁、归因桩），
 * 行未挂载（B 态）/行组件形制/env-off 的三态锁在 test/slim-arrived-row.test.ts
 * 独立进程锁（旗标进程级静态，本进程装臂后不可回退）：'arrived'（缺省）=落地精简（时机归落地：
 * pre-step 对新落盘大 R 即落即桩，无开轮豁免、有开轮门控，冷 resume 不追改历史，
 * 被动目录 cadence 锁压缩）；off 面=显式 `off|0`，字节不变（关侧逃生口）。开轮门控 = 宿主 fold 对非 append
 * tool/result 只过 requireTurn；轮间隙拒发（session-43df801e 案的根纪律）。
 * **退役注记（2026-11-30 随批）**：第三态 retention（时机归墙：组剪落定后对保留
 * 大 R 瘦、开轮豁免）已退役——D 两面成对批裁定基座 arrived/off，该态从未进判据
 * 也未跑过批；`1` 走非法=缺省面（退役批时=off，翻转批后=arrived）。原 SL1–SL5/SL8 随该案退役（编号不重排），其中与
 * 时机无关的**共享面**断言迁至 arrived 案（SA1 扩卫生/callId/queryPruned，SA8
 * 加载链正控），SL6 只留候选纯函数半、SL7 改两态。
 *
 * 变异锁台账（SA=arrived 案；SL=共享面残留）：
 *  SL6 候选纯函数锁：selectSlimCandidates——收益下限过滤 + 最旧优先 + 每事务上限
 *      （开轮豁免半随 retention 案删除——arrived 恰以「无豁免」为行为命题，SA1 锁）。
 *  SL7 逃生口锁：resolveSlimMode 两态（缺省开：显式 off/0=关侧逃生口、其余含非法
 *      含退役值 '1'=缺省面 arrived）。
 *  SL 形参账：slimReserveChars/slimResultText 几何账。
 *  SA1 即落即桩锁（arrived）：游标后新落大 R 在开轮内照桩（**无开轮豁免**=行为
 *      命题本体）；冷启动不追改历史（基线游标）；二遍幂等；双栖即时入账（活表收录 +
 *      queryPruned 内核命中 + 原文逐字）；桩面卫生（原 SL1 迁移半：无 STUB_PREFIX/
 *      无 recall 指路/无 `→` 绑定/标记线无冒号）；callId 逐字（原 SL3 迁移半）；
 *      变异：arrived 误带开轮豁免 / 基线游标缺失 / 桩文塞回 handle ⇒ 红。
 *  SA2 召回副本豁免锁：tool=recall_history 的大结果不瘦（反递归环闸），同批正控
 *      照瘦；变异：isRecallTool 判漏 ⇒ 红（recall 自噬）。
 *  SA3 附件豁免锁：含 image 块的大 R 不瘦（图片不可文本召回）；
 *      变异：附件判据丢 ⇒ 红。
 *  SA4 模式隔离锁：off 态 slimArrivals 零动作（字节不变）；
 *      变异：模式门控漏 ⇒ 红。
 *  SA5 arrived 开轮门控：轮间隙新落大 R 拒瘦（豁免取消 ≠ 门控取消）；
 *      变异：门控随豁免一起被删 ⇒ 红（毒档）。
 *  SA6 arrived 指南锁：会话开局静态文案在位（诞生与压缩解耦）、目录未出无指空、
 *      被动目录快照语义披露、末句跨刷新点恒定（缓存零波动）。
 *  SA7 两态 env 锁（=SL7 的 arrived 面，合并锁于 SL7）。
 *  SA8 加载链正控（原 SL8 迁移）：arrived 发射产物过宿主 strict/transformed 完整
 *      加载链（非 append tool/result 的开轮合法性最终裁判 = 宿主 fold 本身）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import { mkSession } from './helpers/mk-session.ts'
import type { Session } from '@deepseek-ai/dsh-session'
import { sessionFormatCatalog as formatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import { assertReleasedV4Relationships, assertV4RowAdmission } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { ArgpEngine } from '../src/argp-engine.ts'
import { arrivedGuideText, FactorEngine, resolveSlimMode, type FactorEngineHost, type SlimMode } from '../src/factor/engine.ts'
import {
  SLIM_MAX_PER_TX, SLIM_MARKER_LINE, selectSlimCandidates, slimReserveChars, slimResultText,
} from '../src/factor/in-place-slim.ts'
import { STUB_PREFIX } from '../src/factor/factor-atoms.ts'
import { isWorkingSetTool } from '../src/factor/working-set-tools.ts'
import { armSlimArrived } from '../src/factor/slim-arrived-arm.ts'
import { detectOpenTurn, rawEventText, sessionEvents } from '../src/log-access.ts'

async function makeSlimEngine(slimMode: SlimMode): Promise<{ host: FactorEngineHost; factor: FactorEngine }> {
  // FAC-50：行挂载模拟（C 态）——旗标 boot 期一次性、幂等；未挂载态（B）正控在
  // test/slim-arrived-row.test.ts（独立进程，旗标默认 false）。
  armSlimArrived()
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: 'slim test persona' } })
  await ctx.plugin(ArgpEngine, { windowTokens: 100, retainTokens: 50, recencyGuard: 0, maxPasses: 8 })
  const engine = ctx.compaction as ArgpEngine
  const host = engine as unknown as FactorEngineHost
  return { host, factor: new FactorEngine(host, { slimMode }) }
}

async function makeSession(id: string): Promise<Session> {
  // 与 factor-v4-reload 同款从 turn/start 起步：system/message 头在 encode 面要求
  // turn 字段、且非加载链正控所需——夹具最小化，不引入无谓形态。
  return await mkSession(id)
}

/**
 * 宿主 V4 生命周期合法的完整轮（factor-v4-reload 同构：轮内 n 个 step，每 step 一组
 * A(tool-call)→tool/call→tool/result）——重载正控要求 tool/result 落在开放 turn+step，
 * factor-clip 的无生命周期夹具只够发射断言，不够加载链。
 */
interface GroupSpec { callId: string; tool: string; args: string; text: string }
function buildFullTurn(session: Session, turn: number, userText: string, groups: GroupSpec[], close = true): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: userText }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  groups.forEach((g, i) => {
    const step = i + 1
    session.append('step/start', { turn, step } as never)
    session.append('assistant/message', {
      stream: [], turn, step,
      message: createAssistantMessage({
        source: { provider: 'test', model: 'test' },
        content: [{ type: 'text', text: 'doing ' + g.tool }, { type: 'tool-call', id: g.callId, name: g.tool, arguments: g.args } as never],
      }),
    } as never, { surfaceOp: 'append' })
    session.append('tool/call', { turn, step, callId: g.callId, name: g.tool, arguments: g.args } as never)
    session.append('tool/result', {
      turn, step,
      message: {
        role: 'tool', toolCallId: g.callId, isError: false,
        content: [{ type: 'text', text: g.text }],
        source: { kind: 'tool', callId: g.callId }, id: 'm_' + g.callId,
      },
    } as never, { surfaceOp: 'append' })
    session.append('step/end', { turn, step } as never)
  })
  if (close) session.append('turn/end', { turn, reason: { kind: 'completed' } } as never)
}

const BIG_BASH = 'HEAD-MARKER ok\n' + 'x'.repeat(9000) + '\nerror: exit code 7 TAIL-MARKER'
const BIG_READ1 = 'FILEHEAD1 1\n' + 'y'.repeat(9000) + '\nFILETAIL1 last'
const BIG_READ2 = 'FILEHEAD2 1\n' + 'z'.repeat(9000) + '\nFILETAIL2 last'

/**
 * 标准形：turn1 旧 bash 大 R（组剪离场）+ turn2 两枚受焦点保护的 read 大 R
 * （保留 → 瘦身对象）+ 尾部开放 turn3（开轮门控的"开"侧）。
 */
function buildStandard(session: Session, openTail: boolean): { r1: number; r2: number } {
  buildFullTurn(session, 1, '开始任务', [{ callId: 'cb', tool: 'bash', args: '{"command":"npm test"}', text: BIG_BASH }])
  buildFullTurn(session, 2, '继续排查', [
    { callId: 'cr', tool: 'read', args: '{"file_path":"C:/Proj/b.ts"}', text: BIG_READ1 },
    { callId: 'cs', tool: 'read', args: '{"file_path":"C:/Proj/c.ts"}', text: BIG_READ2 },
  ])
  const r1 = findRSeq(session, 'cr')
  const r2 = findRSeq(session, 'cs')
  if (openTail) session.append('turn/start', { turn: 3 })
  return { r1, r2 }
}

function findRSeq(session: Session, callId: string): number {
  const evs = sessionEvents(session) as unknown as Array<{ seq: number; type: string; data?: { message?: { toolCallId?: string } } }>
  for (const e of evs) {
    if (e.type === 'tool/result' && e.data?.message?.toolCallId === callId) return e.seq
  }
  throw new Error('fixture missing tool/result for ' + callId)
}

/** surface 上的可见文本集合（当前投影，replace 副本）。 */
function surfaceTexts(session: Session): string[] {
  const evs = sessionEvents(session) as unknown as Array<{ data?: { message?: { content?: { text?: string }[] } ; content?: { text?: string }[] } }>
  const out: string[] = []
  for (const node of session.surface.nodes as readonly number[]) {
    const e = evs[node as number]
    const raw = e?.data?.message?.content ?? e?.data?.content ?? []
    const blocks = (Array.isArray(raw) ? raw : []) as Array<{ type?: string; text?: string }>
    const t = blocks.filter(b => b?.type === 'text').map(b => b.text ?? '').join('\n')
    if (t !== '') out.push(t)
  }
  return out
}

/** 非 append 的 tool/result（宿主 v4 fold 判据的形态计数）。 */
function toolReplaceCount(session: Session): number {
  return (sessionEvents(session) as unknown as Array<{ type: string; surfaceOp?: unknown }>)
    .filter(e => e.type === 'tool/result' && e.surfaceOp !== undefined && e.surfaceOp !== 'append').length
}

/** 事务括号计数（compactionId 去重 + error end 检出）。 */
function brackets(session: Session): { ends: number; errorEnds: number } {
  const evs = sessionEvents(session) as unknown as Array<{ type: string; data?: { error?: unknown } }>
  let ends = 0
  let errorEnds = 0
  for (const e of evs) {
    if (e.type !== 'compaction/end') continue
    ends += 1
    if (e.data?.error !== undefined) errorEnds += 1
  }
  return { ends, errorEnds }
}

function pairingBalanced(session: Session): boolean {
  const nodes = session.surface.nodes as readonly number[]
  const tail = nodes[nodes.length - 1]
  if (tail === undefined) return true
  try {
    return toolPairingBalancedAfter(session, tail as never)
  } catch {
    return false
  }
}

/** 宿主原生完整加载链（factor-v4-reload 同款入口）。 */
function reloadThroughHostLoadChain(session: Session): void {
  const s = session as unknown as { header: Record<string, unknown>; inheritedEventCount: number }
  const headerRow = formatCatalog.encodeCurrentHeader({ ...s.header, delegationDepth: 0 } as never, s.inheritedEventCount)
  const rows = [headerRow, ...session.snapshotEvents().map(e => formatCatalog.encodeCurrentEvent(e as never))]
  const restore = formatCatalog.createRestore(rows[0], { recovery: 'strict', validation: 'transformed' })
  for (let i = 1; i < rows.length; i += 1) {
    assertV4RowAdmission(rows[i], KNOWN_SESSION_EVENT_TYPES)
    restore.decodeRow(rows[i])
  }
  assertReleasedV4Relationships(restore.finish(), KNOWN_SESSION_EVENT_TYPES)
}

/** 随剪案锁组退役注记：原 runStandard 构造器随 SL1–SL5/SL8 删除（组剪主事务的
 *  通用面由 factor-* 系列锁覆盖，本文件只测瘦身层）。 */

test('SL6 候选纯函数锁：selectSlimCandidates 三判据——收益下限过滤 + 最旧优先 + 每事务上限（开轮豁免半随 retention 案删除：arrived 恰以「无豁免」为行为命题，SA1 锁）', () => {
  const small = { seq: 1, turn: 1, tool: 'read', text: 'short' }
  const olds = Array.from({ length: SLIM_MAX_PER_TX + 3 }, (_, i) => ({
    seq: 100 - i, turn: 1, tool: 'read', text: 'h' + '\n' + 'q'.repeat(3000) + '\nt',
  }))
  const picked = selectSlimCandidates([small, ...olds])
  assert.equal(picked.length, SLIM_MAX_PER_TX, '每事务上限')
  assert.ok(picked.every(p => p.seq <= 100), '小文本被收益下限过滤')
  assert.deepEqual(picked.map(p => p.seq), [...picked.map(p => p.seq)].sort((a, b) => a - b), '最旧优先（seq 升序）')
})

test('SL7 逃生口锁：resolveSlimMode 两态（缺省开——off/0=显式关侧，其余含非法含退役值 1=缺省面 arrived）', () => {
  assert.equal(resolveSlimMode({}), 'arrived', '缺省=arrived（2026-11-30 缺省开翻转批，D 两面批定谳）')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: '' }), 'arrived', '空串视同未设=缺省面')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: 'off' }), 'off', '显式 off=关侧逃生口（EGRESS=0 同形态）')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: '0' }), 'off', '0 兼容历史恒置位左值（bench off 面/旧脚本）=关侧')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: 'arrived' }), 'arrived')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: '1' }), 'arrived', '退役值 1 走非法=缺省面（随剪案已退役，无第三世界可入）')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: 'yes' }), 'arrived', '非法值=缺省面——缺省侧即 96 run 已验面（方向随翻档反转）')
  assert.equal(resolveSlimMode({ ARGP_FACTOR_SLIM: 'OFF' }), 'arrived', '关侧大小写敏感——误写 off 落缺省开面（fail-toward-default，非 fail-open 破坏：arrived 是已验面）')
})

test('SL 形参账：slimReserveChars = 头尾 + 标记线 + 预留；slimResultText 头尾重叠区判 null（族形分支随 CL3 迁移）', () => {
  const reserve = slimReserveChars('command')
  assert.equal(reserve, 160 + 640 + SLIM_MARKER_LINE.length + 160)
  assert.equal(slimResultText('bash', 'short'.repeat(1)), null, '小文本判 null')
  const t = slimResultText('bash', BIG_BASH)
  assert.ok(t !== null && t.includes('HEAD-MARKER') && t.includes('TAIL-MARKER'))
  assert.ok(t.length < BIG_BASH.length / 2, '净压缩')
  // 族形锁（原 factor-clip CL3 迁移：几何本体留在 clip-shape，消费面改锁 slim 桩）——
  // 命令输出尾重（160/640）vs 读文件头重（640/160），同文两模板窗口分配相反。
  const doc = 'A'.repeat(1000) + 'M'.repeat(4000) + 'Z'.repeat(1000)
  const cmd = slimResultText('bash', doc)
  const read = slimResultText('read', doc)
  assert.ok(cmd !== null && read !== null)
  assert.ok(read.startsWith('A'.repeat(640)), 'read 头窗 640 深')
  assert.ok(!read.startsWith('A'.repeat(641)), 'read 头窗不超 640')
  assert.ok(cmd.endsWith('Z'.repeat(640)), 'command 尾窗 640 深')
  assert.ok(!cmd.endsWith('Z'.repeat(641)), 'command 尾窗不超 640')
  assert.ok(read.includes('Z'.repeat(160)) && !read.includes('Z'.repeat(161)), 'read 尾窗 160 深')
  assert.ok(cmd.includes('A'.repeat(160)) && !cmd.includes('A'.repeat(161)), 'command 头窗 160 深')
})

// ── arrived 案（落地精简）─────────────────────────────────────────────────────

const BIG_READ3 = 'FILEHEAD3 1\n' + 'w'.repeat(9000) + '\nFILETAIL3 last'

/** **已开放**轮内续补一个完整 step 组（不发 turn/start——开放轮续用；step 号由调用方给）。 */
function appendOpenStep(session: Session, turn: number, step: number, g: GroupSpec, extraBlocks: unknown[] = []): void {
  session.append('step/start', { turn, step } as never)
  session.append('assistant/message', {
    stream: [], turn, step,
    message: createAssistantMessage({
      source: { provider: 'test', model: 'test' },
      content: [{ type: 'text', text: 'doing ' + g.tool }, { type: 'tool-call', id: g.callId, name: g.tool, arguments: g.args } as never],
    }),
  } as never, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step, callId: g.callId, name: g.tool, arguments: g.args } as never)
  session.append('tool/result', {
    turn, step,
    message: {
      role: 'tool', toolCallId: g.callId, isError: false,
      content: [{ type: 'text', text: g.text }, ...extraBlocks],
      source: { kind: 'tool', callId: g.callId }, id: 'm_' + g.callId,
    },
  } as never, { surfaceOp: 'append' })
  session.append('step/end', { turn, step } as never)
}

test('SA1 即落即桩锁：游标后新落大 R 在开轮内照桩；冷启动不追改历史；二遍幂等；双栖即时', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa1')
  host.bindSession(session)
  buildStandard(session, true) // turn3 开放
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 0, '冷启动基线游标：历史原子不追改（组剪/retention 决策面）')
  const dumpBefore = surfaceTexts(session).join('\n')
  assert.ok(dumpBefore.includes('y'.repeat(9000)), '历史大 R 原文完整在场')
  appendOpenStep(session, 3, 1, { callId: 'cn', tool: 'pwsh', args: '{"command":"npm run probe"}', text: BIG_READ3 })
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 1, '新落大 R 即落即桩——开轮在途也照瘦（arrived 无开轮豁免=行为命题本体）')
  const dump = surfaceTexts(session).join('\n')
  assert.ok(dump.includes(SLIM_MARKER_LINE) && dump.includes('FILEHEAD3') && dump.includes('FILETAIL3'), '桩形=头尾留真')
  assert.ok(!dump.includes('w'.repeat(9000)), '新落中段离场')
  assert.ok(dump.includes('y'.repeat(9000)), '历史面未被波及（改动只落面尾）')
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 1, '二遍零新桩（游标 + 已瘦 + 克隆结构三重防线）')
  const rN = findRSeq(session, 'cn')
  const ledger = factor.ledgerForRecall(session)
  assert.ok(ledger.hasEntry(rN), '落地瘦身原子即时入被剪账本（list_labels 活表立即可用）')
  const raw = rawEventText(session, rN)
  assert.ok(raw !== null && raw.text === BIG_READ3, '原文逐字仍可取回（append-only 不破）')
  assert.ok(ledger.vocabularyRows('command', 20).rows.some(r => r.key.includes('npm')),
    '主动目录（活表）即时收录；被动快照 cadence 锁压缩不归本路径管')
  // 双栖查询内核半（原 SL4 迁移）：queryPruned = recall_history 的交集通路
  const docKey = ledger.vocabularyRows('command', 20).rows.map(r => r.key).find(k => k.includes('npm'))!
  const q = ledger.queryPruned({ labels: [docKey], limit: 5, order: 'relevant' })
  assert.ok(q.rows.some(r => r.rootSeq === rN), 'queryPruned（recall_history 查询内核）命中落地瘦身原子')
  // 桩面卫生半（原 SL1 迁移，D-clip rel: 泄漏根因的回归锁）+ callId 逐字（原 SL3 迁移）
  const slimmed = surfaceTexts(session).filter(t => t.includes(SLIM_MARKER_LINE))
  assert.equal(slimmed.length, 1, '桩恰一枚')
  for (const t of slimmed) {
    assert.ok(!t.includes(STUB_PREFIX), '非 STUB_PREFIX 文本族（consolidate/贴标互不干扰）')
    // FAC-50 归因桩正反控：归因+找回通道必须在（#11 病理回归锁——宿主同款线+无提示
    // 被读成不可逆截断）；内部命名空间必须不在（D-clip 红线沿袭）。
    assert.ok(t.includes('dsh-argp') && t.includes('recall_history') && t.includes('search_history'),
      '标记线=归因 dsh-argp + 两条公开找回通道（缺任一 ⇒ 退回「不可逆截断」误读面）')
    assert.ok(t.includes('rather than rerun'), '祈使找回指令在场（探针实测祈使式找回≈陈述式 2 倍，禁静默丢短语）')
    assert.ok(t.includes('the full original'), '可得性语在场（2026-12-26 探针：点明完整原文仍在，下一拍找回 57%→77%；缺此半句模型自述「recall 未必含被剪段」转重取材）')
    assert.ok(!t.includes('宿主') && !t.includes('pruner'), '不归因宿主/不写 pruner 字样（谁剪谁署名）')
    assert.ok(!t.includes('rel:') && !t.includes('document:') && !/\[\[/.test(t), '桩内无内部标签/handle 形态（D-clip 25/25 泄漏谱系禁回潮）')
    assert.ok(!t.includes('→'), '零 handle 绑定形态')
    const markerLine = t.split('\n').find(l => l.includes(SLIM_MARKER_LINE))!
    assert.ok(!markerLine.includes(':'), '标记线自身无冒号（不示范 ns:value）')
    assert.ok(!markerLine.includes('[... tool result middle pruned ...]'), '宿主同款样式谱系禁回潮（FAC-50 弃谱系裁定）')
    // 状态与指令同处缺口位：指令单独挪到结果末尾=模型读成无出路的截断（同批探针 42% vs 合写 61%，p<.001）
    assert.ok(markerLine.includes('rather than rerun') && t.split('\n').filter((l) => l.includes('rather than rerun')).length === 1,
      '祈使指令只在中段标记线内（禁拆成「中段状态 + 尾行指令」）')
  }
  const replacedCallIds = (sessionEvents(session) as unknown as Array<{ type: string; surfaceOp?: unknown; data?: { message?: { toolCallId?: string } } }>)
    .filter(e => e.type === 'tool/result' && e.surfaceOp !== undefined && e.surfaceOp !== 'append')
    .map(e => e.data?.message?.toolCallId)
  assert.deepEqual(replacedCallIds, ['cn'], '被瘦桩 callId 逐字（配对应答在场，投影不空转）')
  const b = brackets(session)
  assert.equal(b.ends, 1, '落地瘦身独立一笔事务（无组剪参与）')
  assert.equal(b.errorEnds, 0)
  assert.ok(pairingBalanced(session), '面尾改写后 tool-pairing 平衡')
})

test('SA2 召回副本豁免锁：tool=recall_history 的大结果不瘦（反递归环闸），同批正控照瘦', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa2')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session)
  appendOpenStep(session, 3, 1, { callId: 'cx', tool: 'recall_history', args: '{"labels":["document:c:/proj/a.ts"]}', text: BIG_READ3 })
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 0, '召回结果再被落地精简 = recall 自噬（与 decide 事实层 :745 同族闸）')
  assert.ok(surfaceTexts(session).join('\n').includes('w'.repeat(9000)), '召回副本原文在场')
  appendOpenStep(session, 3, 2, { callId: 'cn', tool: 'pwsh', args: '{"command":"npm run e"}', text: BIG_READ1 })
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 1, '同批正控：普通大 R 照瘦（豁免只点名召回族）')
})

test('SA3 附件豁免锁：含 image 块的大 R 不瘦（图片不可文本召回）', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa3')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session)
  appendOpenStep(session, 3, 1, { callId: 'ci', tool: 'pwsh', args: '{"command":"npm run img"}', text: BIG_READ3 },
    [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }])
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 0, '附件 R 双向硬保护沿组剪纪律')
  assert.ok(surfaceTexts(session).join('\n').includes('w'.repeat(9000)))
})

test('SA4 模式隔离锁：off 态 slimArrivals 零动作（字节不变；retention 态已退役，两态不塌）', async () => {
  for (const mode of ['off'] as const) {
    const { host, factor } = await makeSlimEngine(mode)
    const session = await makeSession('slim-sa4-' + mode)
    host.bindSession(session)
    buildStandard(session, true)
    factor.slimArrivals(session)
    appendOpenStep(session, 3, 1, { callId: 'cn', tool: 'read', args: '{"file_path":"C:/Proj/d.ts"}', text: BIG_READ3 })
    factor.slimArrivals(session)
    factor.slimArrivals(session)
    assert.equal(toolReplaceCount(session), 0, mode + ' 态落地钩子必须零动作')
    assert.ok(!surfaceTexts(session).join('\n').includes(SLIM_MARKER_LINE), mode + ' 态无标记线')
  }
})

test('SA5 arrived 开轮门控：轮间隙新落大 R 拒瘦（豁免取消 ≠ 门控取消）', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa5')
  host.bindSession(session)
  buildStandard(session, false) // 全程无开放轮
  appendOpenStepGuarded(session)
  factor.slimArrivals(session)
  factor.slimArrivals(session)
  assert.equal(detectOpenTurn(session), null, '前置：轮间隙')
  assert.equal(toolReplaceCount(session), 0,
    '非 append tool/result 轮间隙无合法表达（session-43df801e 纪律）——落地态同样拒发')
  assert.ok(surfaceTexts(session).join('\n').includes('w'.repeat(9000)))
})

function appendOpenStepGuarded(session: Session): void {
  buildFullTurn(session, 3, '新需求', [{ callId: 'cn', tool: 'pwsh', args: '{"command":"npm run d"}', text: BIG_READ3 }])
}

test('SA6 arrived 指南锁：会话开局静态文案（诞生与压缩解耦）、目录未出无指空、快照语义披露、末句恒定；router 三锚点', () => {
  const bare = arrivedGuideText('')
  assert.ok(bare.includes('the log keeps every original verbatim'), '必须句一：pruner 存在且原文逐字在场（目录未出也在位）')
  assert.ok(bare.includes('recall it with recall_history'), '必须句二：取回原文走 recall_history（用户裁定 2026-11-30）')
  assert.ok(!bare.includes('the labels below'), '目录未出：不指空（"the labels below" 改写为活表指引）')
  assert.ok(bare.includes('list_labels returns the live vocabulary'), '主动活表指引（router 底座自带，P4 缺环出口）')
  assert.ok(bare.includes('greps pruned tool results and condensed prose'), 'search 范围=召回池（账本原文非面投影，dual-wield 头尾在面仍全文可搜）')
  assert.ok(!bare.includes('never text still visible'), '可见性禁令误伤措辞不得回潮（复核修正 2026-11-30，细则归 description/footer）')
  assert.ok(bare.includes('Elision is not a verdict'), '认知锚点随 router 化存活（vocab-context 同源）')
  assert.ok(bare.includes('refreshes only when a compaction runs'), '被动目录=压缩时点快照的语义披露（arrived 专属尾句）')
  const withDir = arrivedGuideText('Pruned atoms … recall it with recall_history using the labels below — never reconstruct.\nVOCAB-ROWS')
  assert.ok(withDir.startsWith('Pruned atoms … recall it with recall_history using the live vocabulary (list_labels) — never reconstruct.'),
    '目录在场：原位改写措辞，前缀逐字保留')
  const i = bare.indexOf(' Large tool results')
  const j = bare.indexOf(' Rules:')
  assert.ok(i > 0 && j > i, '落地时机句插在 Rules: 约束块前——约束块钉末位高权槽，说明句不得后挂稀释')
  const tail = bare.slice(i, j)
  assert.ok(tail.length > 40 && withDir.endsWith(tail), '落地时机句跨刷新点逐字恒定 ⇒ 缓存零波动（无 Rules 引导的快照文本退回直贴尾部）')
  assert.ok(bare.endsWith('Replies must be self-contained.'), 'Rules 块（三约束祈使句）为指南末段')
})

test('SA8 加载链正控（原 SL8 迁移）：arrived 发射产物过宿主 strict/transformed 完整加载链', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa8')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session)
  appendOpenStep(session, 3, 1, { callId: 'cn', tool: 'pwsh', args: '{"command":"npm run d2"}', text: BIG_READ3 })
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 1, '前置：确有一笔原位 replace')
  reloadThroughHostLoadChain(session)
})

test('SA9 一视同仁锁（FAC-50 方案C 翻转批）：名册谓词纯函数保留（wall/组剪仍消费）；落地层不分工具族——read 同批照剪（工作集豁免随姿势退役，找回=归因桩+指南三级阶梯）', async () => {
  // 名册谓词直锁（分类层仍是 wall 候选族唯一事实源；arrived 接线面已弃用本谓词）
  for (const t of ['read', 'write', 'edit', 'grep', 'glob']) assert.ok(isWorkingSetTool(t, []), t + ' 入工作集族')
  for (const t of ['pwsh', 'bash', 'web_fetch', 'job_output', 'query_log', 'read_config', 'recall_history']) {
    assert.ok(!isWorkingSetTool(t, []), t + ' 不入工作集族（档案族/召回族/测试域工具）')
  }
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa9')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session) // 基线游标
  appendOpenStep(session, 3, 1, { callId: 'cws', tool: 'read', args: '{"file_path":"C:/Proj/ws.ts"}', text: BIG_READ3 })
  appendOpenStep(session, 3, 2, { callId: 'cwx', tool: 'pwsh', args: '{"command":"npm run ws"}', text: 'PWSHHEAD 1\n' + 'q'.repeat(9000) + '\nPWSHTAIL last' })
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 2, '一视同仁：read 与 pwsh 各一笔桩（豁免随 FAC-50 姿势从 arrived 接线退役）')
  const dump = surfaceTexts(session).join('\n')
  assert.ok(!dump.includes('w'.repeat(9000)) && dump.includes('FILEHEAD3') && dump.includes('FILETAIL3'),
    'read 大 R 落地入桩：头尾留真、中段离场（统一宿主形=宿主级剪姿提前到零撕裂时刻）')
  assert.ok(dump.includes(SLIM_MARKER_LINE + '〔省略') && dump.includes('字〕'),
    'read 桩带省略字数与归因标记线（找回走 recall_history，原文整枚在 log）')
  assert.ok(!dump.includes('q'.repeat(9000)) && dump.includes('PWSHHEAD') && dump.includes('PWSHTAIL'),
    'pwsh 中段离场、头尾留真')
  const replacedCallIds = (sessionEvents(session) as unknown as Array<{ type: string; surfaceOp?: unknown; data?: { message?: { toolCallId?: string } } }>)
    .filter(e => e.type === 'tool/result' && e.surfaceOp !== undefined && e.surfaceOp !== 'append')
    .map(e => e.data?.message?.toolCallId)
  assert.deepEqual(replacedCallIds, ['cws', 'cwx'], '两桩同批落面尾（候选层无族豁免，前缀缓存零撕裂不变）')
})

test('SA10 墙时机夹剪锁（末 5 轮地板形，issue #9 根修）：窗外留存工作集大 R 就地夹剪；鲜面（末 5 轮含开区未见面）地板豁免；二遍幂等；加载链正控', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa10')
  host.bindSession(session)
  // 地板形夹具（鲜面地板改判据：窗外旧大 R 才是墙的对象）：turn1 bash 大 R + read 大 R1
  // （窗外 → 夹剪靶）；turn2..5 小 bash 垫轮（撑出末 5 轮）；开放 turn6 read 大 R2
  // （未见面 → 地板豁免——#9 病理形本体）。墙直调（fresh 缺省 ⇒ openTurn 自推，
  // 保护线 turn≥6-5+1=2）；组剪「档案族整枚离场」面由其余 buildStandard 锁在位。
  buildFullTurn(session, 1, '开始任务', [
    { callId: 'cb', tool: 'bash', args: '{"command":"npm test"}', text: BIG_BASH },
    { callId: 'cr', tool: 'read', args: '{"file_path":"C:/Proj/b.ts"}', text: BIG_READ1 },
  ])
  for (let t = 2; t <= 5; t += 1) {
    buildFullTurn(session, t, '小步 ' + t, [{ callId: 'f' + t, tool: 'bash', args: '{"command":"echo ' + t + '"}', text: 'ok ' + t }])
  }
  buildFullTurn(session, 6, '继续排查', [
    { callId: 'cs', tool: 'read', args: '{"file_path":"C:/Proj/c.ts"}', text: BIG_READ2 },
  ], false)
  factor.slimArrivals(session) // 基线游标：历史不动（首见定标即返，C 态亦不追改历史）
  assert.equal(toolReplaceCount(session), 0)
  factor.slimWall(session)
  const dump = surfaceTexts(session).join('\n')
  assert.ok(dump.includes(SLIM_MARKER_LINE), 'wall 夹剪落地（窗外 read 大 R1 头尾桩）')
  assert.ok(dump.includes('FILEHEAD1') && dump.includes('FILETAIL1'), 'read1 头尾在面')
  assert.ok(!dump.includes('y'.repeat(9000)), 'read1 中段离场（窗外才剪，截断时机归墙依旧）')
  assert.ok(dump.includes('z'.repeat(9000)) && dump.includes('FILEHEAD2'), 'read2（开放轮未见面）全量在面——鲜面地板豁免（#9）')
  const r1 = findRSeq(session, 'cr')
  const r2 = findRSeq(session, 'cs')
  const ledger = factor.ledgerForRecall(session)
  assert.ok(ledger.hasEntry(r1), '墙夹剪同样双栖入账（recall_history 可取回）')
  assert.ok(!ledger.hasEntry(r2), '鲜面 read2 未剪不入账')
  const raw1 = rawEventText(session, r1)
  assert.ok(raw1 !== null && raw1.text === BIG_READ1, '原文逐字可取回（append-only 不破）')
  // 二遍幂等：已瘦/克隆/shadowed/地板防线，不产生新替换
  const before = toolReplaceCount(session)
  factor.slimWall(session)
  assert.equal(toolReplaceCount(session), before, '二遍零新桩')
  const b = brackets(session)
  assert.equal(b.errorEnds, 0, '无 error-end')
  reloadThroughHostLoadChain(session) // 宿主 strict/transformed 完整加载链
})

test('SA11 wall 开轮门控：轮间隙时墙夹剪拒发（非 append tool/result 无合法表达），且不破坏既有面', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa11')
  host.bindSession(session)
  buildStandard(session, false) // 全程无开放轮
  factor.slimArrivals(session)
  factor.slimWall(session)
  assert.equal(detectOpenTurn(session), null, '前置：轮间隙')
  assert.equal(toolReplaceCount(session), 0, '墙侧同守 session-43df801e 纪律')
  assert.ok(surfaceTexts(session).join('\n').includes('y'.repeat(9000)))
})

test('SA12 单维度分类锁（FAC-50 翻转批）：分类谓词真值表原样（wall 候选族消费）；arrived 侧不再差分路径形——日志形与普通 read 同批照剪；墙候选族不收日志形（漏网形归组剪，墙不特判）', async () => {
  // 分类谓词真值表（单维度出口 = 名册 ∧ ¬日志形 read；例外只在此层判一次）
  assert.ok(isWorkingSetTool('read', ['C:/Proj/app.ts']), '普通路径 read=操作数')
  assert.ok(!isWorkingSetTool('read', ['C:/build/build.log']), '扩展名例外（.log）')
  assert.ok(!isWorkingSetTool('read', ['C:/var/std.out']), '扩展名例外（.out）')
  assert.ok(!isWorkingSetTool('read', ['C:\\x\\logs\\run.txt']), '目录段例外（\\logs\\ 全限定四形）')
  assert.ok(isWorkingSetTool('read', ['C:/x/logs\\run.txt']), '混合斜杠形刻意不收（probe6 零命中弃，漏形=保守侧）')
  assert.ok(isWorkingSetTool('read', []), 'files 空 ⇒ fail-closed 保守保真')
  assert.ok(isWorkingSetTool('read', ['C:/x/CHANGELOG.md', 'C:/x/catalog/lib/i.ts']), 'changelog/catalog 裸形不咬')
  assert.ok(isWorkingSetTool('write', ['C:/logs/build.log']), 'write 的 .log 目标仍是操作数（只认 read）')
  assert.ok(isWorkingSetTool('grep', ['C:/logs/a.log']), 'grep 指针语义不沾路径闸')
  // 端到端·落地层（FAC-50 C 态）：日志形与普通 read 同批照剪——arrived 不再差分
  // 路径形（日志路径闸的 arrived 接线随姿势退役；分类层与墙侧族闸原样存活）。
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-sa12')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session) // 基线游标
  appendOpenStep(session, 3, 1, { callId: 'clg', tool: 'read', args: '{"file_path":"C:/proj/logs/build.log"}', text: 'LOGHEAD 1\n' + 'l'.repeat(9000) + '\nLOGTAIL last' })
  appendOpenStep(session, 3, 2, { callId: 'ctx', tool: 'read', args: '{"file_path":"C:/proj/same.ts"}', text: 'TSHEAD 1\n' + 'w'.repeat(9000) + '\nTSTAIL last' })
  factor.slimArrivals(session)
  const dump = surfaceTexts(session).join('\n')
  assert.ok(!dump.includes('l'.repeat(9000)) && dump.includes('LOGHEAD') && dump.includes('LOGTAIL'),
    '日志形 read 落地照剪（头尾留真）')
  assert.ok(!dump.includes('w'.repeat(9000)) && dump.includes('TSHEAD') && dump.includes('TSTAIL'),
    '普通 read 同批照剪（FAC-50：arrived 不分路径形，找回走归因桩）')
  assert.equal(toolReplaceCount(session), 2, '两枚同批各一笔桩——路径闸 arrived 接线退役的行为面本体')
  // 端到端·墙侧窄角（相对双维度 era 的行为面差异钉）：窗外未剪日志形不入候选族，
  // 墙不剪（归组剪整组处置）；同窗外真工作集大 R 照剪正控。
  const { host: h2, factor: f2 } = await makeSlimEngine('arrived')
  const s2 = await makeSession('slim-sa12w')
  h2.bindSession(s2)
  buildFullTurn(s2, 1, '开始任务', [
    { callId: 'clw', tool: 'read', args: '{"file_path":"C:/proj/logs/nightly.log"}', text: 'LWHEAD 1\n' + 'm'.repeat(9000) + '\nLWTAIL last' },
    { callId: 'crw', tool: 'read', args: '{"file_path":"C:/Proj/w.ts"}', text: BIG_READ1 },
  ])
  for (let t = 2; t <= 5; t += 1) {
    buildFullTurn(s2, t, '小步 ' + t, [{ callId: 'f' + t, tool: 'bash', args: '{"command":"echo ' + t + '"}', text: 'ok ' + t }])
  }
  buildFullTurn(s2, 6, '继续', [{ callId: 'cs2', tool: 'bash', args: '{"command":"pwd"}', text: 'ok' }], false)
  f2.slimWall(s2) // 墙直调且 arrived 未跑 ⇒ 日志形大 R 为未剪形（漏网角）
  const dump2 = surfaceTexts(s2).join('\n')
  assert.ok(dump2.includes('m'.repeat(9000)) && dump2.includes('LWHEAD'),
    '窗外未剪日志形不入墙候选族（单维度：族闸即全判，墙不特判日志路径）')
  assert.ok(!dump2.includes('y'.repeat(9000)) && dump2.includes('FILEHEAD1'),
    '同窗外真工作集大 R 照剪（墙主通道不受影响）')
})

// ---------------------------------------------------------------------------
// S5 批（R 批三，2026-12-09）：TXN-4 emitSlimTx 失败面锁。
// R 批二勘：「SA 系外围」系锁指空——SA1..SA8 全成功面，error-end/warn 零锁。
// 注入=包一层 session.append 对 compaction/summary 抛错（brackets ①「成功 end 之后再抛」
// 同族注错术）；主流程隔离两半=游标已推不重吃同面 + 新落面照常成桩。
// ---------------------------------------------------------------------------

test('SL-F1 emitSlimTx 失败面：事务中途抛 ⇒ 恰一条 error-end、零 replace、锚点与账本零污染、不外抛', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-f1')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session) // 基线游标定到尾
  // 锚点在引擎宿主桶（ArgpEngine.stateOf）；slimmedSeqs 在 factor 私有桶（SessionFactorState）。
  const anchorBefore = (host.stateOf(session) as unknown as { lastRealAnchorSeq: number }).lastRealAnchorSeq
  const fst = (factor as unknown as { stateOf(s: Session): { slimmedSeqs: Set<number> } }).stateOf(session)
  appendOpenStep(session, 3, 1, { callId: 'cf', tool: 'pwsh', args: '{"command":"npm run probe"}', text: BIG_READ3 })
  const rF = findRSeq(session, 'cf')
  const patched = session as unknown as { append: (t: string, d: unknown, o?: unknown) => unknown }
  const origAppend = patched.append.bind(session)
  patched.append = ((type: string, data: unknown, opts?: unknown) => {
    if (type === 'compaction/summary') throw new Error('INJECTED slim summary append failure')
    return origAppend(type, data, opts)
  }) as typeof patched.append
  try {
    factor.slimArrivals(session) // 不得外抛（主流程隔离·第一层）
  } finally {
    patched.append = origAppend as typeof patched.append
  }
  const b = brackets(session)
  assert.equal(b.ends, 1, '失败事务必须闭合括号（catch 补 error-end，不留裸 start）')
  assert.equal(b.errorEnds, 1, '恰一条 error-end')
  const endEv = (sessionEvents(session) as unknown as Array<{ type: string; data?: { error?: string } }>)
    .find(e => e.type === 'compaction/end')
  assert.ok(String(endEv?.data?.error).includes('INJECTED slim summary append failure'), 'error 说明透传')
  assert.equal(toolReplaceCount(session), 0, 'replace 在 summary 之后——失败事务零改写')
  assert.equal((host.stateOf(session) as unknown as { lastRealAnchorSeq: number }).lastRealAnchorSeq, anchorBefore,
    '锚点重置在 try 尾——失败不触锚（重保守冗余面不污染）')
  assert.equal(fst.slimmedSeqs.has(rF), false, '失败不入已瘦账（二遍可再判——游标另论）')
  assert.equal(factor.ledgerForRecall(session).hasEntry(rF), false, '被剪账本零入账（双栖即时只属成功路）')
})

test('SL-F2 失败后主流程隔离：游标已推不重吃同面；新落大 R 照常成桩（成功路逐字节不变）', async () => {
  const { host, factor } = await makeSlimEngine('arrived')
  const session = await makeSession('slim-f2')
  host.bindSession(session)
  buildStandard(session, true)
  factor.slimArrivals(session)
  appendOpenStep(session, 3, 1, { callId: 'cf', tool: 'pwsh', args: '{"command":"npm run probe"}', text: BIG_READ3 })
  const patched = session as unknown as { append: (t: string, d: unknown, o?: unknown) => unknown }
  const origAppend = patched.append.bind(session)
  let arm = true
  patched.append = ((type: string, data: unknown, opts?: unknown) => {
    if (arm && type === 'compaction/summary') throw new Error('INJECTED once')
    return origAppend(type, data, opts)
  }) as typeof patched.append
  try { factor.slimArrivals(session) } finally { arm = false; patched.append = origAppend as typeof patched.append }
  const b1 = brackets(session)
  assert.equal(b1.errorEnds, 1, '前置：一发失败')
  factor.slimArrivals(session)
  assert.equal(brackets(session).ends, 1, '游标已推过失败轮 ⇒ 同面不重吃、不重发事务（失败面静默重放=双 start 温床）')
  appendOpenStep(session, 3, 2, { callId: 'cg', tool: 'pwsh', args: '{"command":"npm run again"}', text: BIG_READ1 })
  factor.slimArrivals(session)
  assert.equal(toolReplaceCount(session), 1, '新落大 R 照常即落即桩（失败隔离承诺本体）')
  const b2 = brackets(session)
  assert.equal(b2.ends, 2)
  assert.equal(b2.errorEnds, 1, '旧 error-end 不增（成功事务走成功尾）')
  assert.ok(surfaceTexts(session).join('\n').includes(SLIM_MARKER_LINE), '第二笔桩形在场')
})
