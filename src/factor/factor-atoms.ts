/**
 * 事件流 → 因子决策原料（design-2.0 §3.1 接线层；引擎侧唯一碰事件形态的地方）。
 *
 * 形态纪律（P0 真实归档实核，坑账全部内化）：
 *  - issuer 关联 = **callId**（tool/call 事件 `{callId,name,arguments}` ×
 *    tool/result `data.message.content[0].toolCallId`），不是 seq±1；
 *  - R 文本在 `tool-result` 块的**嵌套 content 递归**——只取顶层 text 会全空；
 *  - 剪枝 replace 链会产生同 callId 的 tool/result 副本——本层**不去重**，
 *    去重是 FactorLedger 的 rootSeq 职责（职责分层）；
 *  - isError 双形态：V4 `message.isError` 顶层 / V3 tool-result 块内。
 */
import { extractTags } from './tag-extract.ts'
import { indexKeys } from './factor-ledger.ts'
import { extractPreview, type PreviewBits } from './interactive.ts'
import type { RTags } from './types.ts'

/** 事件形状的最小结构型（SessionEvent 的读侧投影，避免 import 宿主类型传染）。 */
export interface EventLike {
  seq: number
  type: string
  data?: Record<string, unknown>
  surfaceOp?: unknown
}

/** Atom 的读侧投影（argp-types.Atom 的字段子集）。 */
export interface AtomLike {
  seq: number
  type: 'U' | 'A' | 'R' | 'X'
  turn: number
  text: string
  toolCallIds: string[]
}

export interface CallInfo {
  name: string
  args: unknown
  seq: number
}

/** tool/call 事件 + A 事件内嵌 tool-call 块 双形态索引（先到者胜）。 */
export function indexCalls(events: readonly EventLike[]): Map<string, CallInfo> {
  const byId = new Map<string, CallInfo>()
  for (const e of events) {
    if (e.type === 'tool/call') {
      const d = e.data ?? {}
      const callId = typeof d['callId'] === 'string' ? (d['callId'] as string) : undefined
      if (callId !== undefined && !byId.has(callId)) {
        byId.set(callId, { name: String(d['name'] ?? ''), args: d['arguments'], seq: e.seq })
      }
      continue
    }
    if (e.type !== 'assistant/message') continue
    const content = (e.data as { message?: { content?: unknown } } | undefined)?.message?.content
    if (!Array.isArray(content)) continue
    for (const b of content as Array<Record<string, unknown>>) {
      if (b['type'] !== 'tool-call' || typeof b['id'] !== 'string') continue
      if (!byId.has(b['id'])) byId.set(b['id'], { name: String(b['name'] ?? ''), args: b['arguments'], seq: e.seq })
    }
  }
  return byId
}

/**
 * R 事件文本投影：text 块 + tool-result 嵌套 content 递归（P0 首轮病灶锁）。
 * capChars 只影响 errorish 文本信号与 sizeChars 的口径（大输出照样被 size 键排前）。
 */
export function resultTextOf(e: EventLike, capChars = 32_768): string {
  const msg = (e.data ?? {})['message'] as { content?: unknown } | undefined
  const parts: string[] = []
  let n = 0
  const grab = (blocks: unknown): void => {
    if (!Array.isArray(blocks)) return
    for (const b of blocks) {
      if (n >= capChars) return
      if (b === null || typeof b !== 'object') continue
      const bb = b as { type?: string; text?: string; content?: unknown }
      if (bb.type === 'text' && typeof bb.text === 'string') {
        parts.push(bb.text)
        n += bb.text.length
      } else if (bb.type === 'tool-result') {
        grab(bb.content)
      }
    }
  }
  grab(msg?.content)
  return parts.join('\n')
}

/** isError 双形态（V4 message 顶层 / V3 tool-result 块内），取 OR。 */
export function isErrorOf(e: EventLike): boolean {
  const msg = (e.data as { message?: { isError?: unknown; content?: unknown } } | undefined)?.message
  if (msg?.isError === true) return true
  const blocks = msg?.content
  if (Array.isArray(blocks)) {
    for (const b of blocks as Array<Record<string, unknown>>) {
      if (b['type'] === 'tool-result' && b['isError'] === true) return true
    }
  }
  return false
}

/** session 头事件的 cwd（事件时环境；缺 undefined——绝不拿当前 cwd 凑）。 */
export function sessionCwdFromEvents(events: readonly EventLike[]): string | undefined {
  for (const h of events) {
    const cwd = h.data?.['cwd']
    if (h.type === 'session' && typeof cwd === 'string') return cwd
  }
  return undefined
}

export interface RTagInput {
  seq: number
  turn: number
  callId: string | undefined
  tool: string
  resultText: string
  tags: RTags
  /** R 内含 image/file 块（含 tool-result 嵌套 content）：文本桩会丢附件 ⇒ 硬保护。 */
  hasAttachment?: boolean
  /** 交互族 Q/A 预览（design-tool-facet §2；名单外/形状不符 = undefined）。
   *  **在线与重建同点提取**（本函数唯一提取点）——ZT6 逐字节一致由此保证。 */
  preview?: PreviewBits
}

/** 事件 data 内是否有附件块（image/file，递归 tool-result 的嵌套 content）。 */
export function hasAttachmentBlocks(data: unknown): boolean {
  const scan = (blocks: unknown): boolean => {
    if (!Array.isArray(blocks)) return false
    for (const b of blocks) {
      if (b === null || typeof b !== 'object') continue
      const o = b as { type?: unknown; content?: unknown }
      if (o.type === 'image' || o.type === 'file') return true
      if (scan(o.content)) return true
    }
    return false
  }
  const d = data as { content?: unknown; message?: { content?: unknown } } | undefined
  return scan(d?.content) || scan(d?.message?.content)
}

/** 事件 data 内是否有 **image** 附件块（递归 tool-result 嵌套 content；**图专属**——
 *  file 不算）。attachment:image / attachment:file 是同族独立值段，不可用
 *  hasAttachmentBlocks 顶替（file 会把 attachment:file 预留位提前弄脏；
 *  image-prune 设计稿 §11.2 P0-② 纪律）。 */
export function hasImageBlocks(data: unknown): boolean {
  const scan = (blocks: unknown): boolean => {
    if (!Array.isArray(blocks)) return false
    for (const b of blocks) {
      if (b === null || typeof b !== 'object') continue
      const o = b as { type?: unknown; content?: unknown }
      if (o.type === 'image') return true
      if (scan(o.content)) return true
    }
    return false
  }
  const d = data as { content?: unknown; message?: { content?: unknown } } | undefined
  return scan(d?.content) || scan(d?.message?.content)
}

/** 事件 data 内是否有 **file** 附件块（递归同域；file 专属——image 不算）。
 *  D1 barrier 拆族（image-prune v5 §5）需要 image/file 独立事实，hasAttachmentBlocks
 *  合并布尔不够；三兄弟判据同形同域（§11.2 单源纪律）。 */
export function hasFileBlocks(data: unknown): boolean {
  const scan = (blocks: unknown): boolean => {
    if (!Array.isArray(blocks)) return false
    for (const b of blocks) {
      if (b === null || typeof b !== 'object') continue
      const o = b as { type?: unknown; content?: unknown }
      if (o.type === 'file') return true
      if (scan(o.content)) return true
    }
    return false
  }
  const d = data as { content?: unknown; message?: { content?: unknown } } | undefined
  return scan(d?.content) || scan(d?.message?.content)
}

/** 桩 R 文本前缀（engine.stubText 产出）：日志驱动贴标的排除判据。 */
export const STUB_PREFIX = '[已剪·因子]'

/**
 * **日志根事件驱动**贴标（resume 重放的正解）：遍历日志 tool/result 事件，
 * replace 副本经 `resolveRootSeqs`（log-access.ts:280）折回原 seq——被剪 R 的
 * 原事件离场 surface 后仍可入账（"账本 = shadowed 投影"在 resume 下建得起来）。
 *
 * 排除项：① replace 副本（root≠自身 seq，原文账记在原 seq 上）；② 桩事件
 * （STUB_PREFIX 文本——桩不是新 R，进 sticky/candidates 都是污染）。
 * turn 取事件 data.turn（缺 0，与 atomize 口径一致）。
 */
export function tagRsFromLog(
  events: readonly EventLike[],
  sessionCwd: string | undefined,
  resolveRoot: (seq: number) => number[],
): Map<number, RTagInput> {
  const calls = indexCalls(events)
  const out = new Map<number, RTagInput>()
  for (const e of events) {
    if (e.type !== 'tool/result') continue
    const root = resolveRoot(e.seq)[0]
    if (root !== undefined && root !== e.seq) continue
    const resultText = resultTextOf(e)
    if (resultText.startsWith(STUB_PREFIX)) continue
    // callId 双形：V3=content[0].toolCallId（AI SDK 标准块，testkit fixture 形）；
    // **V4（宿主 0.1.7+/npm headless 实测）= message.toolCallId 顶层 + role:'tool' +
    // content 单 text 块**。只认前者 ⇒ V4 会话全部 callId undefined ⇒ compactIfNeeded
    // 发射循环逐条 continue ⇒ 剪枝决策正确但 replace 永不落盘（2026-11-11 ai-server 实锤）。
    const msg = (e.data ?? {})['message'] as { content?: Array<{ toolCallId?: string }>; toolCallId?: unknown } | undefined
    const callId = msg?.content?.[0]?.toolCallId ?? msg?.toolCallId
    const call = typeof callId === 'string' ? calls.get(callId) : undefined
    const turnRaw = e.data?.['turn']
    const tags = extractTags({
      tool: call?.name ?? '',
      rawArgs: call?.args,
      resultText,
      sessionCwd,
      isError: isErrorOf(e),
    })
    const toolName = call?.name ?? ''
    // attachment:image 结构标签发生位（设计稿 §11.2）：恒日志面、真值才写字段——
    // 非图原子的 RTags 对象形状零变化（行关=键集零漂移）。
    if (hasImageBlocks(e.data)) tags.hasImage = true
    const preview = extractPreview(toolName, call?.args, resultText) ?? undefined
    out.set(e.seq, {
      seq: e.seq, turn: typeof turnRaw === 'number' ? turnRaw : 0,
      callId: typeof callId === 'string' ? callId : undefined,
      tool: toolName, resultText, tags, hasAttachment: hasAttachmentBlocks(e.data),
      ...(preview !== null && preview !== undefined ? { preview } : {}),
    })
  }
  return out
}

/**
 * 焦点标签集（§2.5 定稿措辞）：最近 focalTurns 轮**存活 U/A** 文本命中的 canonical
 * 标签（extractTags 文本兜底通道，同 canonical 单点）——**不是**"最近轮全部原子"。
 * U/A 是 cue 链载体，A 恒留正是前提；R 的键要成为焦点须经 U/A 叙事引用。
 */
export function focalLabels(
  atoms: readonly AtomLike[],
  latestTurn: number,
  focalTurns: number,
  sessionCwd: string | undefined,
): Set<string> {
  const out = new Set<string>()
  for (const a of atoms) {
    if (a.turn <= latestTurn - focalTurns) continue
    if (a.type !== 'U' && a.type !== 'A') continue
    const t = extractTags({ tool: '', rawArgs: null, resultText: a.text, sessionCwd })
    for (const key of indexKeys(t)) out.add(key)
  }
  return out
}

// focalCommandLabels（medium 带焦点命令标签，§2.5 v1.1/spike51 args 实发口径）已随
// T-3 焦点分级臂退役 2026-11-30——medium 排序带是 tiered-only 通道（决策回放零分歧定谳）。

// ---------------------------------------------------------------------------
// staleness 覆盖证明（释放向：覆盖须**证明**，部分读永不覆盖全量读）
// ---------------------------------------------------------------------------

const INF = Number.POSITIVE_INFINITY

function rangeOf(r: RTags['readRange']): [number, number] {
  if (r === null) return [0, INF] // 全量读
  const start = r.offset ?? 0
  return [start, r.limit === null || r.limit === undefined ? INF : start + r.limit]
}

/** old ⊆ new（同为对该文件的成功 read；new 更新）。 */
export function rangeCovered(old: RTags['readRange'], next: RTags['readRange']): boolean {
  const [a0, a1] = rangeOf(old)
  const [b0, b1] = rangeOf(next)
  return b0 <= a0 && a1 <= b1
}

/**
 * seq → 是否被后续同文件成功读覆盖。只看 READ 类成功 R；错误读不作覆盖证据。
 * P1-d 保守：issuer 工具名缺失（''）不认 read 类（与 retention-score 的族下限同口径）。
 *
 * A6：按文件分桶后只在**同一文件的读序列**里找后续覆盖者（原实现对每对候选都
 * 跑全量 `files.includes`，是 O(R²·F)）。语义逐条等价：存在 next（同文件 ∧ seq 更大
 * ∧ 非 errorish ∧ old⊆next 区间）。同文件读序列通常很短，找到即 break。
 */
export function supersededMarks(tagsBySeq: ReadonlyMap<number, RTagInput>): Map<number, boolean> {
  const reads = [...tagsBySeq.values()].filter(x => x.tool === 'read' || x.tool === 'view')
  const byFile = new Map<string, RTagInput[]>()
  for (const r of reads) {
    for (const f of r.tags.files) {
      const bucket = byFile.get(f)
      if (bucket === undefined) byFile.set(f, [r])
      else bucket.push(r)
    }
  }
  for (const bucket of byFile.values()) bucket.sort((a, b) => a.seq - b.seq)

  const out = new Map<number, boolean>()
  for (const old of reads) {
    // 读**失败**（结构化 isError）的 R 不产生可用内容：它的"被覆盖"没有意义，若标
    // superseded，排序会当"已有新版"先剪——丢的是唯一的错误现场。注意不能用 errorish：
    // 成功读取的日志内容里出现 ENOENT 也会置真（本测试集 c1 即此形态）。
    if (old.tags.failed === true) continue
    let covered = false
    for (const file of old.tags.files) {
      const bucket = byFile.get(file)
      if (bucket === undefined) continue
      // 首个 seq > old.seq 的位置（bucket 已升序）。
      let lo = 0
      let hi = bucket.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (bucket[mid]!.seq <= old.seq) lo = mid + 1
        else hi = mid
      }
      for (let i = lo; i < bucket.length && !covered; i += 1) {
        const next = bucket[i]!
        if (next.tags.errorish) continue
        if (rangeCovered(old.tags.readRange, next.tags.readRange)) covered = true
      }
      if (covered) break
    }
    if (covered) out.set(old.seq, true)
  }
  return out
}
