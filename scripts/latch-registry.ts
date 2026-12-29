// B1 闩注册表（结构治理 2026-12-09，ratchet 10）——决策矩阵的可演进性底座。
//
// 病理：`session-state.ts` 的状态位交互面超出工作记忆（治理计划 §0），正确性已归机器
// （锁+变异+ratchet），本脚本把「每状态位一条六字段 + 交互对在册」也归机器：
//   六字段 = { 名称, 置位点, 消费点, 复位条件, 存续期, 作用向 }；
//   存续期 ∈ 轮 | 会话 | 单调 | 消费即清；作用向 ∈ 释放 | 保护 | 观测。
// ratchet 10：session-state.ts 字段集与 LATCHES 注册表**双向相等**（新位必登记、删位必销账），
// 串入 `npm run check` 与 CI。矩阵文档由 `--emit` 生成到 docs/latch-matrix.md（本地文档区，
// 不入库）；`--check` 只判不写盘（CI 形态；矩阵文件缺席时跳过新鲜度比对，循 anchors 先例）。
//
// 语义注释不进注册表——session-state.ts 的字段头注才是语义真相，本表只锁结构与证据锚。
// 运行：node --import ./scripts/ts-import-rewrite-loader.mjs scripts/latch-registry.ts [--check|--emit]
//   [--state=<path>] [--matrix=<path>]

import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const LIFETIMES = ['轮', '会话', '单调', '消费即清'] as const
export const POLARITIES = ['释放', '保护', '观测'] as const
export type Lifetime = (typeof LIFETIMES)[number]
export type Polarity = (typeof POLARITIES)[number]

export interface Latch {
  /** 字段名（= session-state.ts SessionRuntimeState 的键）。 */
  name: string
  /**
   * 置位点：file:line[]，写/累加/覆盖的发生地。锚=仓库相对路径:行号，行内必须含位名
   * （C1-3 起机械核对，见 {@link checkAnchors}）；无生产写点的如实以「（…）」说明形入账。
   */
  set: string[]
  /** 消费点：file:line[]，读取并据以决策的发生地（可含 getter 透出）。 */
  consume: string[]
  /** 复位条件：一句话 + 锚点（"无"或滚动淘汰也如实写）。 */
  reset: string
  lifetime: Lifetime
  polarity: Polarity
}

export interface Pair {
  a: string
  b: string
  /** 交互一句话：谁在什么场合读写谁、共同构成什么纪律。 */
  note: string
}

// —— 数据源（人工策展；ratchet 10 保证「在册」+ 锚点机械核对（C1-3：declLineOf 派生声明位 +
//    checkAnchors 落点验名），六字段**语义**对错仍靠锁面+人审——锚活≠语义对） ——
export const LATCHES: Latch[] = [
      { name: 'records',
    set: ['src/prune-tx.ts:520', 'src/session-lifecycle.ts:418'],
    consume: ['src/argp-engine.ts:300', 'src/argp-command.ts:342'],
    reset: '无显式复位——telemetryCap 滚动淘汰（pushBounded）',
    lifetime: '会话', polarity: '观测' },
      { name: 'recallCalls',
    set: ['src/factor/recall-labels.ts:323', 'src/factor/recall-labels.ts:364', 'src/factor/recall-labels.ts:427', 'src/factor/search-history.ts:208', 'src/factor/search-history.ts:344', 'src/factor/search-history.ts:383', 'src/factor/search-history.ts:454'],
    consume: ['src/argp-engine.ts:301', 'src/argp-command.ts:368'],
    reset: '无显式复位——telemetryCap 滚动淘汰（pushBounded）',
    lifetime: '会话', polarity: '观测' },
      { name: 'prunedNodeIndex',
    set: ['src/session-state.ts:212（notePrunedNode，幂等按 key）'],
    consume: ['src/argp-engine.ts:303', 'src/argp-engine.ts:303（getter 透出；卡片直读已随批次 3-2 退场）'],
    reset: '明细上限触顶时按最小 key 淘汰（A5；notePrunedNode 内）',
    lifetime: '会话', polarity: '观测' },
      { name: 'prunedNodeTotal',
    set: ['src/session-state.ts:201（notePrunedNode +1，不随明细淘汰回退）'],
    consume: ['src/argp-command.ts:359'],
    reset: '永不——单调计数与明细上限成对（A5）',
    lifetime: '单调', polarity: '观测' },
      { name: 'recallCallsThisTurn',
    set: ['src/factor/recall-labels.ts:73（+1）'],
    consume: ['src/factor/recall-labels.ts:72（≥上限 ⇒ 拒）'],
    reset: '轮变即归零 src/factor/recall-labels.ts:70（安全阀对·recallTurn 同步）',
    lifetime: '轮', polarity: '保护' },
      { name: 'recallTurn',
    set: ['src/factor/recall-labels.ts:69（轮变记录）'],
    consume: ['src/factor/recall-labels.ts:68（轮变判断）'],
    reset: '逐轮覆盖',
    lifetime: '轮', polarity: '保护' },
      { name: 'recallCharsUsed',
    set: ['src/recall.ts:132（+= 本次返回字符数）'],
    consume: ['src/recall.ts:100', 'src/recall.ts:119', 'src/recall.ts:121'],
    reset: '轮变归零 src/recall.ts:108 + 压缩成功即清零 src/prune-tx.ts:548（双保险）',
    lifetime: '轮', polarity: '保护' },
      { name: 'recallBudgetTurn',
    set: ['src/recall.ts:107（轮变记录）'],
    consume: ['src/recall.ts:106（轮变判断）'],
    reset: '逐轮覆盖（预算对·recallCharsUsed 同步）',
    lifetime: '轮', polarity: '保护' },
      { name: 'lastRealPromptTokens',
    set: ['src/engine-mount.ts:176', 'src/argp-engine.ts:544（锚点失效清零）', 'src/argp-engine.ts:534', 'src/prune-tx.ts:559（事务重置）', 'src/factor/image-prune.ts:187（图剪桩后全量重估，c4）'],
    consume: ['src/engine-mount.ts:190', 'src/engine-mount.ts:190（钳制闸 bite 日志：面峰=此+out）', 'src/engine-mount.ts:231', 'src/budget.ts:276（占用算术）'],
    reset: '事务成功后用压缩后 surface 重置 src/prune-tx.ts:559（锚点三件套同清）',
    lifetime: '会话', polarity: '观测' },
      { name: 'lastRealOutTokens',
    set: ['src/engine-mount.ts:180', 'src/argp-engine.ts:546（清零臂）', 'src/argp-engine.ts:546', 'src/prune-tx.ts:562', 'src/factor/slim-emit.ts:149（全量重估清零，B2-4 迁出）', 'src/factor/image-prune.ts:188（图剪桩后清零，c4）'],
    consume: ['src/budget.ts:262', 'src/budget.ts:276（=0 ⇒ 字符估算回退）', 'src/engine-mount.ts:232'],
    reset: '事务重置 src/prune-tx.ts:562（锚点三件套同清）',
    lifetime: '会话', polarity: '观测' },
      { name: 'lastRealAnchorSeq',
    set: ['src/argp-engine.ts:338', 'src/engine-mount.ts:181', 'src/argp-engine.ts:547（清零臂）', 'src/argp-engine.ts:534', 'src/prune-tx.ts:563', 'src/factor/image-prune.ts:189（图剪桩后锚推进日志尾，c4）'],
    consume: ['src/argp-engine.ts:547（回填日志）', 'src/budget.ts:249', 'src/budget.ts:266', 'src/engine-mount.ts:227（新鲜锚纪律判据，TRG-21）'],
    reset: '事务重置 src/prune-tx.ts:563（锚点三件套同清）',
    lifetime: '会话', polarity: '观测' },
      { name: 'resolvedWindowTokens',
    set: ['src/argp-engine.ts:604（种子缩放）', 'src/budget.ts:223（resolveScaledBudgets 学习覆盖）'],
    consume: ['src/recall.ts:98（recall 预算分母）', 'src/argp-command.ts:291'],
    reset: '无显式复位——窗口缩放变更时由 resolveScaledBudgets 重学覆盖',
    lifetime: '会话', polarity: '释放' },
      { name: 'auditWarnings',
    set: ['src/argp-engine.ts:813', 'src/argp-engine.ts:813', 'src/prune-tx.ts:516（shift 控上限）'],
    consume: ['src/argp-engine.ts:346（getter）', 'src/argp-command.ts:362'],
    reset: '超 telemetryCap 即 shift（滚动）',
    lifetime: '会话', polarity: '观测' },
      { name: 'rebuiltCompactionIds',
    set: ['src/session-lifecycle.ts:397', 'src/session-lifecycle.ts:388（重建成功入账）'],
    consume: ['src/session-lifecycle.ts:382', 'src/session-lifecycle.ts:386（幂等+告警不重复）', 'src/argp-engine.ts:348'],
    reset: '无——幂等守卫集合只增',
    lifetime: '单调', polarity: '保护' },
      { name: 'shadowedSession',
    set: ['src/recall.ts:38（换会话换代）'],
    consume: ['src/recall.ts:37（换代判断）'],
    reset: '换会话即覆盖（四件套原子重建的哨兵）',
    lifetime: '会话', polarity: '保护' },
      { name: 'shadowedSet',
    set: ['src/recall.ts:39（换代重建）', 'src/recall.ts:61（无在途事务快路）', 'src/recall.ts:67（end 成功刷入 pending）'],
    consume: ['src/recall.ts:72（召回排除隐身 seq）', 'src/seq-bitset.ts:6'],
    reset: '换会话清空重建 src/recall.ts:39',
    lifetime: '会话', polarity: '保护' },
      { name: 'shadowedScanned',
    set: ['src/recall.ts:40（换代归零）', 'src/recall.ts:71（游标推进）'],
    consume: ['src/recall.ts:43（续扫起点）'],
    reset: '换会话归零重建',
    lifetime: '会话', polarity: '保护' },
      { name: 'shadowedPending',
    set: ['src/recall.ts:41（换代 null）', 'src/recall.ts:57（start 开批）', 'src/recall.ts:62（prune 事件累积）'],
    consume: ['src/recall.ts:61', 'src/recall.ts:65（end 成功才刷入 shadowedSet）'],
    reset: 'end 成功刷入后置 null src/recall.ts:68；end 带 error 则滞留待下轮补账',
    lifetime: '消费即清', polarity: '保护' },
      { name: 'searchIndex',
    set: ['src/factor/search-history.ts:345（零命中置 null）', 'src/factor/search-history.ts:384', 'src/factor/search-history.ts:455'],
    consume: ['src/factor/search-history.ts:191'],
    reset: '每次查询整体覆盖（刀C 单槽）',
    lifetime: '会话', polarity: '观测' },
      { name: 'searchQuery',
    set: ['src/factor/search-history.ts:346', 'src/factor/search-history.ts:385', 'src/factor/search-history.ts:456'],
    consume: ['（无生产消费方——单槽诊断位；test/search-history.test.ts 断言）'],
    reset: '每次查询整体覆盖（与 searchIndex 同写）',
    lifetime: '会话', polarity: '观测' },
      { name: 'b6Streak',
    set: ['src/engine-plan.ts:173（terminal-b6 +1）', 'src/engine-plan.ts:185（summarize 路 =0）', 'src/engine-plan.ts:211（prune-only 路 =0）', 'src/engine-plan.ts:236（none·无需压缩 =0 条件清零，旧 :1239 臂随 B2-3 迁此）'],
    consume: ['src/engine-plan.ts:174（≥3 ⇒ 不空转仅去重上报）'],
    reset: '出现 summarize 形态即归零',
    lifetime: '会话', polarity: '保护' },
      { name: 'lastPruneRelease',
    set: ['src/engine-plan.ts:204（prose 瘦身成功置 -1 哨兵）', 'src/engine-plan.ts:229（= 实释放）'],
    consume: ['src/engine-plan.ts:218（churn 第一因子：< 地板 ⇒ 事务无效）'],
    reset: 'prose 成功置 -1 哨兵 src/engine-plan.ts:204（churn 对同清）',
    lifetime: '会话', polarity: '保护' },
      { name: 'lastPruneEntryCtx',
    set: ['src/engine-plan.ts:205（prose 成功清 0）', 'src/engine-plan.ts:222（抑制臂只推入场点）', 'src/engine-plan.ts:230（事务后更新）'],
    consume: ['src/engine-plan.ts:221（churn 日志）', 'src/engine-plan.ts:219（churn 第二因子：入场无新面）'],
    reset: 'prose 成功清 0（churn 对同清）',
    lifetime: '会话', polarity: '保护' },
      { name: 'cacheSamples',
    set: ['src/argp-engine.ts:1569（request 事件 pushBounded）'],
    consume: ['src/argp-command.ts:375'],
    reset: '无显式复位——telemetryCap 滚动淘汰',
    lifetime: '会话', polarity: '观测' },
      { name: 'lastCompaction',
    set: ['src/argp-engine.ts:1476（compaction/end 成功）'],
    consume: ['src/argp-engine.ts:1476（last 读取）'],
    reset: '下一次成功事务覆盖',
    lifetime: '会话', polarity: '观测' },
      { name: 'compactionAwaitingReply',
    set: ['src/argp-engine.ts:1477（end 成功与 lastCompaction 同写）'],
    consume: ['src/argp-engine.ts:1477（firstAfter 判定）', 'src/argp-engine.ts:1477（stale 判定）'],
    reset: '下一次 request 采样即清 src/argp-engine.ts:1309',
    lifetime: '消费即清', polarity: '观测' },
      { name: 'clampLatch',
    set: ['src/engine-mount.ts:197（clamp-gate bite）'],
    consume: ['src/engine-trigger.ts:73（pre-step 处置判据）'],
    reset: '消费即清 src/engine-trigger.ts:74（事件驱动非循环，与 hidePending 同纪律）',
    lifetime: '消费即清', polarity: '保护' },
      { name: 'clampBites',
    set: ['src/engine-mount.ts:198（bite +1）'],
    consume: ['（无生产消费方——单调观测位；test/clamp-gate.test.ts 断言）'],
    reset: '永不',
    lifetime: '单调', polarity: '观测' },
      { name: 'clampGuardWarned',
    set: ['src/engine-mount.ts:206（首次 guard-advisory）'],
    consume: ['src/engine-mount.ts:206（warn-once 守卫）'],
    reset: '永不——warn-once 单调',
    lifetime: '单调', polarity: '观测' },
      { name: 'maxTokensLatch',
    set: ['src/engine-mount.ts:256（max-tokens 触发臂 distortion 形，TRG-21）'],
    consume: ['src/engine-trigger.ts:98（pre-step 处置判据）'],
    reset: '消费即清 src/engine-trigger.ts:99（事件驱动非循环，与 clampLatch 同纪律）',
    lifetime: '消费即清', polarity: '保护' },
      { name: 'maxTokensHits',
    set: ['src/engine-mount.ts:257（distortion 形 +1；钳制/自预算/保守支路不计）'],
    consume: ['（无生产消费方——单调观测位；test/max-tokens-arm.test.ts 断言）'],
    reset: '永不',
    lifetime: '单调', polarity: '观测' },
      { name: 'hidePending',
    set: ['src/engine-mount.ts:163（slim-arrived 事件成功，监听器只写标志）'],
    consume: ['src/argp-engine.ts:1488（consumeThinkingHide 判据）'],
    reset: '消费即清 src/argp-engine.ts:1228',
    lifetime: '消费即清', polarity: '释放' },
      { name: 'hideStubMode',
    set: ['src/engine-mount.ts:292（400 报文执法「reasoning_content 必须回传」⇒ 翻桩）'],
    consume: ['src/engine-mount.ts:292（幂等）', 'src/argp-engine.ts:1502（planThinkingHide 入参）'],
    reset: '永不——400 自愈单调不回翻',
    lifetime: '单调', polarity: '释放' },
      { name: 'compactSourceCommandId',
    set: ['src/argp-engine.ts:1339（compactNow 手动路设发起命令 ID）'],
    consume: ['src/prune-tx.ts:349（start/summary/end 三事件统一展开）', 'src/prune-tx.ts:479（checkpoint source 同值）', 'src/prune-tx.ts:523（end 展开）', 'src/factor/slim-emit.ts:88（slim 事务同值）'],
    reset: '事务尾 finally 清 src/argp-engine.ts:1132（防串账；2026-12-11 入桶批后桶隔离天然防跨会话互清）',
    lifetime: '消费即清', polarity: '观测' },
      { name: 'compactRecoveryKind',
    set: ['src/engine-mount.ts:341（request-error/request-finish 报文驱动 ⇒ endpoint-400）', 'src/engine-trigger.ts:76（钳制闸消费臂 ⇒ clamp）', 'src/engine-trigger.ts:101（max-tokens 触发臂消费 ⇒ max-tokens，TRG-21）'],
    consume: ['src/prune-tx.ts:438（compaction/summary.recoveryKind 附加字段）', 'src/engine-trigger.ts:80（clamp 日志回读可见性）', 'src/engine-trigger.ts:101（max-tokens 日志回读可见性）'],
    reset: '调用方 finally 清 src/engine-mount.ts:342 / src/engine-trigger.ts:86 / src/engine-trigger.ts:110（catch 各分支 return 也走 finally）',
    lifetime: '消费即清', polarity: '观测' },
]

// 交互对（策展在册面；未校对对数由矩阵如实报，诞生即进矩阵的流程纪律见治理 §B）。
export const PAIRS: Pair[] = [
  { a: 'recallTurn', b: 'recallCallsThisTurn', note: '安全阀对：recallTurn 判轮变，同句把计数归零（recall-labels.ts:68-70）' },
  { a: 'recallBudgetTurn', b: 'recallCharsUsed', note: '预算对：轮变 syncBudgetTurn 归零字数累计（recall.ts:106-108）；压缩成功另有第二复位（prune-tx.ts:548 双保险）' },
  { a: 'lastRealPromptTokens', b: 'lastRealOutTokens', note: '锚点三件套：事务成功同清（prune-tx.ts:559-563）；out=0 时预算侧回退字符估算（budget.ts:262-276）' },
  { a: 'lastRealOutTokens', b: 'lastRealAnchorSeq', note: '锚点三件套：usage 三枚同写（argp-engine.ts:516-519）、失效清零臂（:526-528）、事务同清（prune-tx.ts:559-563）、图剪桩后全量重估同写（factor/image-prune.ts:187-189）' },
  { a: 'lastRealPromptTokens', b: 'clampLatch', note: '钳制闸门用锚点面峰（face=lastRealPromptTokens+out）判 bite，咬中才置闩（engine-mount.ts:184）' },
  { a: 'clampLatch', b: 'hidePending', note: '同一 pre-step 消费纪律：事件驱动非循环、消费即清（consumeThinkingHide 判据 argp-engine.ts:1227、即清 :1228）' },
  { a: 'clampGuardWarned', b: 'clampLatch', note: '护栏不等式不成立 ⇒ 只 warn 一次且不置闩（engine-mount.ts:190-191）' },
  { a: 'lastCompaction', b: 'compactionAwaitingReply', note: 'end 成功同写（argp-engine.ts:1215-1216）；后者下一次 request 采样消费即清（:1309）' },
  { a: 'shadowedSession', b: 'shadowedSet', note: '换会话四件套原子换代：哨兵 shadowedSession 判换代，set/scanned/pending 同句重建（recall.ts:37-41）' },
  { a: 'shadowedPending', b: 'shadowedSet', note: 'end 成功才把 pending 刷入 set（带 error 滞留补账）——隐身账不漏不冒进（recall.ts:61-68）' },
  { a: 'lastPruneRelease', b: 'lastPruneEntryCtx', note: 'churn 抑制两因子，缺一不可（engine-plan.ts:218-221）；prose 成功同清（:204-205）' },
  { a: 'searchIndex', b: 'searchQuery', note: '刀C 单槽：每次查询整体覆盖、同写同清（search-history.ts:345-346/384-385/455-456）' },
  { a: 'hideStubMode', b: 'hidePending', note: '桩模式作为 planThinkingHide 入参改变处置形态（argp-engine.ts:1241），hidePending 触发同一消费面' },
  { a: 'resolvedWindowTokens', b: 'recallCharsUsed', note: 'recall 预算分母=学习窗口（recall.ts:98-99：5%/10% 线）；窗口重学即改预算尺度' },
  { a: 'prunedNodeIndex', b: 'prunedNodeTotal', note: 'A5 明细上限 × 单调计数：notePrunedNode 同维护，明细按 key 淘汰而总数不回退（session-state.ts:177-195）' },
  { a: 'compactSourceCommandId', b: 'compactRecoveryKind', note: '事务内瞬态对（2026-12-11 入桶批）：同一 set→prune-tx 读→finally 清纪律，三事件出身/身分归因都要求在事务内可见（prune-tx.ts:349/438/479/523）' },
  { a: 'clampLatch', b: 'compactRecoveryKind', note: 'clamp 消费臂同句置身分（engine-trigger.ts:73 ⇒ clamp）——闩驱动的事务在 summary 里带 recoveryKind 出身分账' },
  { a: 'clampLatch', b: 'maxTokensLatch', note: '同一 pre-step 并联消费臂（engine-trigger.ts:70/:95）：同一 usage 锚点上钳制形（>95%线）与失真形（≤线）互斥，两闩同真只可能来自不同样本，各清各闩' },
  { a: 'maxTokensLatch', b: 'compactRecoveryKind', note: 'max-tokens 消费臂同句置身分（engine-trigger.ts:98 ⇒ max-tokens）——TRG-21 出身分账第三键，与 clamp/endpoint-400 三向分账' },
  { a: 'maxTokensLatch', b: 'lastRealAnchorSeq', note: '新鲜锚纪律（engine-mount.ts:214）：turn/end 的 seq 必须严格越过锚 seq 才判形——零锚/旧锚定罪会拿上一轮或空账触发回收' },
]

// —— 机器侧 ——

/** 从 session-state.ts 源码枚举 SessionRuntimeState 字段（接口体内 `name:` 声明行）。 */
export function enumerateFields(stateSrc: string): string[] {
  const start = stateSrc.indexOf('export interface SessionRuntimeState {')
  if (start < 0) return []
  const body = stateSrc.slice(start + 'export interface SessionRuntimeState {'.length)
  const end = body.indexOf('\n}')
  if (end < 0) return []
  const fields: string[] = []
  for (const raw of body.slice(0, end).split('\n')) {
    const m = /^[ \t]*([A-Za-z][A-Za-z0-9]*)\??:/.exec(raw)
    if (m) fields.push(m[1])
  }
  return fields
}

/**
 * 声明行推导（C1-3，2026-12-11）：`line` 手填位曾整体漂移（B1 建册后经 engine-mount/trigger
 * 拆面，dry-run 实锤 DECL-DEAD 成片）——声明位本就是 SessionRuntimeState 体内可推导事实，
 * 自此由本函数派生进矩阵，手填退场，此类漂移整族消灭。
 */
export function declLineOf(stateSrc: string, name: string): number | null {
  const lines = stateSrc.split(/\r?\n/)
  const startIdx = lines.findIndex(l => l.includes('export interface SessionRuntimeState {'))
  if (startIdx < 0) return null
  const re = new RegExp('^[ \\t]*(?:readonly\\s+)?' + name + '\\??:')
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (lines[i] === '}') return null
    if (re.test(lines[i])) return i + 1
  }
  return null
}

// —— 六字段锚点机械核对（C1-3）——
// 判据：set/consume 条目须为 `路径:行号` 前缀且落点行含位名（别名/改名即失效——出锚不出账，
// 改册不改语义）；`（…）` 说明形=无生产点的如实入账，免验。死锚且不在 ANCHOR_STALE ⇒ 判红
// （新漂移当场拦）；隔离清单命中且仍死 ⇒ 如实计数不判红；命中但已活 ⇒ 提示删行（只减不增）。
const ANCHOR_STALE: string[] = []

export interface AnchorCheck {
  reds: string[]
  stale: number
  descriptive: number
}

export function checkAnchors(readFile: (p: string) => string, latches: Latch[] = LATCHES): AnchorCheck {
  const reds: string[] = []
  const cache = new Map<string, string[] | null>()
  const linesOf = (p: string): string[] | null => {
    if (cache.has(p)) return cache.get(p) ?? null
    let v: string[] | null = null
    try { v = readFile(p).split(/\r?\n/) } catch { v = null }
    cache.set(p, v)
    return v
  }
  let stale = 0
  let descriptive = 0
  for (const l of latches) {
    for (const [field, arr] of [['set', l.set], ['consume', l.consume]] as const) {
      for (const entry of arr) {
        const m = /^((?:src|test|scripts)\/[^:（\s]+):(\d+)/.exec(entry)
        if (m === null) {
          if (entry.startsWith('（')) { descriptive++; continue }
          reds.push('ANCHOR-FMT：' + l.name + '.' + field + ' 锚形不认得且非说明形——须 `路径:行号` 或「（…）」：' + entry)
          continue
        }
        const key = l.name + '.' + field + '@' + entry
        const src = linesOf(m[1])
        const lineNo = Number(m[2])
        const hit = src !== null && src[lineNo - 1] !== undefined && src[lineNo - 1].includes(l.name)
        if (hit) {
          if (ANCHOR_STALE.includes(key)) {
            console.log('[latches] WARN 隔离位已复活，请从 ANCHOR_STALE 删行：' + key)
          }
          continue
        }
        if (ANCHOR_STALE.includes(key)) { stale++; continue }
        const why = src === null ? '文件不在' : src[lineNo - 1] === undefined ? '行号越界（现 ' + (src?.length ?? 0) + ' 行）' : '落点行不含位名'
        reds.push('ANCHOR-DEAD：' + key + '——' + why + '（出锚不出账：重挂真落点，或隔离清单记一笔待清）')
      }
    }
  }
  return { reds, stale, descriptive }
}

/** ratchet 10 判据：字段集与注册表双向相等 + 六字段完备 + 枚举合法 + 交互对引用有效。返回红灯清单。 */
export function validate(stateSrc: string, latches: Latch[] = LATCHES, pairs: Pair[] = PAIRS): string[] {
  const reds: string[] = []
  const fields = enumerateFields(stateSrc)
  if (fields.length === 0) reds.push('ENUM-FAILED：SessionRuntimeState 接口未解析出任何字段（接口被改名/挪动？）')
  const names = new Set(latches.map((l) => l.name))
  for (const f of fields) if (!names.has(f)) reds.push('UNREGISTERED：状态位 ' + f + ' 未入注册表（ratchet 10：新位必登记）')
  for (const n of names) if (!fields.includes(n)) reds.push('STALE-ENTRY：注册表条目 ' + n + ' 已不在 SessionRuntimeState（销账或补字段）')
  const dupCheck = new Set<string>()
  for (const l of latches) {
    if (dupCheck.has(l.name)) reds.push('DUPLICATE：注册表条目重复 ' + l.name)
    dupCheck.add(l.name)
    if (l.set.length === 0) reds.push('INCOMPLETE：' + l.name + ' 置位点为空')
    if (l.consume.length === 0) reds.push('INCOMPLETE：' + l.name + ' 消费点为空')
    if (!l.reset.trim()) reds.push('INCOMPLETE：' + l.name + ' 复位条件为空')
    if (!(LIFETIMES as readonly string[]).includes(l.lifetime)) reds.push('BAD-LIFETIME：' + l.name + ' = ' + l.lifetime)
    if (!(POLARITIES as readonly string[]).includes(l.polarity)) reds.push('BAD-POLARITY：' + l.name + ' = ' + l.polarity)
  }
  const seenPair = new Set<string>()
  for (const p of pairs) {
    if (!names.has(p.a)) reds.push('BAD-PAIR：交互对引用未注册位 ' + p.a)
    if (!names.has(p.b)) reds.push('BAD-PAIR：交互对引用未注册位 ' + p.b)
    if (p.a === p.b) reds.push('SELF-PAIR：' + p.a)
    const key = [p.a, p.b].sort().join(' ↔ ')
    if (seenPair.has(key)) reds.push('DUPLICATE-PAIR：' + key)
    seenPair.add(key)
  }
  return reds
}

/** 矩阵新鲜度判据：盘上投影与注册表渲染逐字节相等（缺席时调用方跳过——docs/ 系本地文档区，CI 无此文件，循 anchors 先例）。 */
export function checkMatrix(diskText: string, body: string, matrixPath = 'docs/latch-matrix.md'): string[] {
  const fresh = diskText === body
  return fresh ? [] : ['MATRIX-STALE：' + matrixPath + ' 与注册表渲染不一致——重跑 npm run latches:emit']
}

function sortFields(x: string, y: string): number {
  return x < y ? -1 : x > y ? 1 : 0
}

/** 矩阵渲染（确定性输出：无时间戳、固定枚举序）。 */
export function renderMatrix(stateSrc: string, latches: Latch[] = LATCHES, pairs: Pair[] = PAIRS): string {
  const fields = [...enumerateFields(stateSrc)].sort(sortFields)
  const n = fields.length
  const lines: string[] = []
  lines.push('# 闩矩阵（B1 生成物——由 scripts/latch-registry.ts --emit 生成，勿手改）')
  lines.push('')
  lines.push('> 数据源 = `scripts/latch-registry.ts`（LATCHES ' + latches.length + ' 条 × 六字段 + PAIRS '
    + pairs.length + ' 对）；字段面 = `src/session-state.ts` SessionRuntimeState（现 ' + n + ' 位）。')
  lines.push('> ratchet 10：字段集与注册表双向相等；本文件是只读投影，语义真相在 session-state.ts 字段头注。')
  lines.push('')
  lines.push('## 1. 状态位六字段总表')
  lines.push('')
  lines.push('| 位（state.ts:行） | 置位点 | 消费点 | 复位条件 | 存续期 | 作用向 |')
  lines.push('|---|---|---|---|---|---|')
  for (const l of [...latches].sort((a, b) => sortFields(a.name, b.name))) {
    lines.push('| `' + l.name + '` (:' + (declLineOf(stateSrc, l.name) ?? '?') + ') | '
      + l.set.join('<br>') + ' | ' + l.consume.join('<br>')
      + ' | ' + l.reset + ' | ' + l.lifetime + ' | ' + l.polarity + ' |')
  }
  lines.push('')
  lines.push('## 2. 交互对（在册 ' + pairs.length + ' 对）')
  lines.push('')
  lines.push('| 交互对 | 纪律 |')
  lines.push('|---|---|')
  for (const p of pairs) {
    lines.push('| `' + p.a + '` ↔ `' + p.b + '` | ' + p.note + ' |')
  }
  const theory = (n * (n - 1)) / 2
  lines.push('')
  lines.push('> 理论交互对 C(' + n + ',2) = ' + theory + '；在册校对 ' + pairs.length + ' 对，未校对 '
    + (theory - pairs.length) + ' 对。未校对≠无交互——流程纪律（治理 §B）要求新闩/新通道诞生即自报交互对进本表。')
  lines.push('')
  lines.push('## 3. 分布')
  lines.push('')
  lines.push('| 存续期 | ' + LIFETIMES.join(' | ') + ' |')
  lines.push('|---|' + LIFETIMES.map(() => '---').join('|') + '|')
  lines.push('| 计数 | ' + LIFETIMES.map((t) => latches.filter((l) => l.lifetime === t).length).join(' | ') + ' |')
  lines.push('')
  lines.push('| 作用向 | ' + POLARITIES.join(' | ') + ' |')
  lines.push('|---|' + POLARITIES.map(() => '---').join('|') + '|')
  lines.push('| 计数 | ' + POLARITIES.map((t) => latches.filter((l) => l.polarity === t).length).join(' | ') + ' |')
  lines.push('')
  return lines.join('\n')
}

function main(): void {
  const argv = process.argv.slice(2)
  const check = argv.includes('--check')
  const argVal = (flag: string, dflt: string): string => {
    const hit = argv.find((a) => a.startsWith(flag + '='))
    return hit ? hit.slice(flag.length + 1) : dflt
  }
  const statePath = argVal('--state', 'src/session-state.ts')
  const matrixPath = argVal('--matrix', 'docs/latch-matrix.md')
  const stateSrc = readFileSync(statePath, 'utf8')
  const reds = validate(stateSrc)
  const anchor = checkAnchors((p) => readFileSync(p, 'utf8'))
  reds.push(...anchor.reds)
  const body = renderMatrix(stateSrc)
  if (reds.length > 0) {
    for (const r of reds) console.error('RED ' + r)
    if (check) process.exit(1)
    console.error('[latches] 注册表有红灯，先修再 emit')
    process.exit(1)
  }
  if (check) {
    if (existsSync(matrixPath)) {
      const mReds = checkMatrix(readFileSync(matrixPath, 'utf8'), body, matrixPath)
      if (mReds.length > 0) { for (const r of mReds) console.error('RED ' + r); process.exit(1) }
    }
    console.log('[latches] OK：注册表 ' + LATCHES.length + ' 条 × 6 字段｜交互对 ' + PAIRS.length
      + '｜ratchet 10 双向相等｜锚点核对绿'
      + (anchor.stale > 0 ? '（隔离清单在账 ' + anchor.stale + '，只减不增）' : '')
      + (anchor.descriptive > 0 ? '｜说明形入账 ' + anchor.descriptive : '')
      + (existsSync(matrixPath) ? '｜矩阵新鲜' : '（矩阵缺席，跳过新鲜度）'))
    return
  }
  mkdirSync(dirname(matrixPath), { recursive: true })
  writeFileSync(matrixPath, body, 'utf8')
  console.log('[latches] 已生成 ' + matrixPath + '（' + LATCHES.length + ' 位 × 6 字段 + ' + PAIRS.length + ' 对）')
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) main()
