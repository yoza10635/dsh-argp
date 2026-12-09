/**
 * 事件触发隐思考（2026-12-07 裁定批）：压缩事务（剪枝/摘要皆算）一旦发射，前缀必破，
 * 该事务之后的请求就把在面 assistant 消息的 thinking 一并隐掉——
 *  - **跨轮存活**：删 reasoning 块（零仿写面；2026-12-07 wire 探针组：官方带 tools 时
 *    跨轮 reasoning 整轮渲染并计费，P1−P3=1320 tok/两枚，删/桩/混合全 200）；
 *  - **开轮出槽组**：换 `[trunc·<seq>]` 桩（≈2 tok、逐枚事件 seq 唯一——反仿写：
 *    模型仿到的任何"思考样张"都是不可续写的孤枚）；
 *  - **开轮焦点槽内**：逐字保留（工作台现场；退化火苗的内容触发仍归宿主 guard）。
 *
 * 红线（wire 实锤，不得放宽）：开轮内**永不删块**——官方带 tools 时开轮每条 assistant
 * 必须携带非空 reasoning_content，缺席即 400（P3-vs-P5 隔离实锤）；空串非法（N3）。
 * 兜底：官方文档口径是跨轮 reasoning_content 也必须回传，今天实测不执法；若哪天执法，
 * request-error 臂认签名 ⇒ 会话翻桩模式重发（自愈见 argp-engine）。
 *
 * **写通道裁定（本批侦察实锤 + issue #5 修复批改道）**：宿主把「改写在世 assistant
 * 事件」这条路双向锁死——surface replace 要求 sourceEventSeqs 覆盖全部被罩节点
 * （dsh-session assertSourceEventReferences），而 assistant/message 明文禁止携带
 * sourceEventSeqs（"embeds its source stream"）⇒ 逐枚事件 replace 形对 assistant
 * 不可能。本批因此走 **marker 事件 + 消息投影**通道（宿主 dsh-compaction-image-offload
 * 同族先例，compaction 缝的官方姿势）：
 *  - `plugin:argp/thinking-hide` 是 log-only marker（无 surfaceOp，不进面、不进 UI
 *    回执）。**issue #5（2.4.0 事故）**：marker 曾以裸 `session.append('argp/…')`
 *    落笔——append() 的 opts 只透传 sourceEventSeqs/surfaceOp，写不进 ignorable；
 *    宿主格式校验对「未知类型且非 ignorable」整件拒收（dsh-session-format-v3-to-v4
 *    逐字报错 "format v4 contains unknown event type"）⇒ 触发过隐思考的会话永久
 *    拒载。本批改走宿主唯一公开 ignorable 写入通道 `appendPluginRecord`，其语法闸
 *    强制 `plugin:` 前缀 ⇒ 类型名随更为 `plugin:argp/thinking-hide`（迁移器对未知
 *    ignorable 事件的重命名目标态正是该形状）。**能力探测降级**：appendPluginRecord
 *    在 peer 地板 0.2.0-rc.1 与 0.2.3-alpha 线主入口缺席（rc.1(0.2.2) 起在位）——
 *    缺席宿主上拒写 marker（隐思考静默降级），宁可不隐、绝不写毒；
 *  - 注册在 ctx.sessions 上的纯投影把 marker 时刻之前**在面**的目标 assistant 消息
 *    改写为删块/桩形态（只改模型可见投影，日志逐字不动 ⇒「原文仍在日志里」成立，
 *    找回路径与组剪同）；
 *  - 投影按事件序折叠 ⇒ 后到的 marker 覆盖先到的（Map last-wins）——400 自愈翻桩
 *    就是补一枚 stub marker；
 *  - kind='project' 使 contentGeneration +1 ⇒ deriveMessages 缓存自动重建 ⇒ marker
 *    一发，下一发请求即见新面（无需任何重试技巧）。
 *
 * 纯性纪律（投影是折叠期代码，抛异常=会话拒载）：project 对脏数据**只跳不抛**
 * （非 assistant 目标、离面 seq、形错 target 一律静默跳过）；输出深冻结；
 * 无外部状态（覆盖/去重账在计划侧从日志 marker 重建，冷 resume 同路）。
 *
 * 卸载语义（issue #5 修复批实锤，取代旧「卸载拒载」警示）：marker 是未知类型 +
 * ignorable 的插件记录——插件在场时按名路由进本投影；插件被卸载时宿主折叠对
 * 「无投影的未知 ignorable 事件」保留并静默跳过（surface planSurfaceEvent 直达
 * skip）⇒ **卸载不再拒载**，只是恢复面不再隐（thinking 重现，日志逐字无损）。
 * 2.4.0 遗留的非 ignorable marker 会话不在保护内：仍需数据修补后才可加载。
 */
// 类型自 dsh-session 主入口取（rc.1 起主入口即 re-export；宿主 0.2.3-alpha 线把
// './surface' 子路径导出删除）。type-only import 编译即擦除 ⇒ bundle 不含此引用。
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** 隐思考决定（log-only）：targets 逐枚点名当时的在面 assistant seq 与其隐法。 */
    'plugin:argp/thinking-hide': { targets: ThinkHideTarget[] }
  }
  interface PluginRecordMap {
    /** issue #5：marker 改走 appendPluginRecord ignorable 通道，名须落本图且带 plugin: 前缀。 */
    'plugin:argp/thinking-hide': { targets: ThinkHideTarget[] }
  }
}

/** marker 事件类型名（appendPluginRecord 与投影共用单一名源；plugin: 前缀为宿主语法闸硬要求）。 */
export const THINKING_HIDE_EVENT = 'plugin:argp/thinking-hide'

/** 隐法两态：del=删块（跨轮），stub=桩（开轮出槽 + 400 执法世界的跨轮兜底）。 */
export type ThinkHideMode = 'del' | 'stub'

export interface ThinkHideTarget {
  readonly seq: number
  readonly mode: ThinkHideMode
}

/**
 * 桩文本：逐枚以**被隐消息的事件 seq** 定址 ⇒ 同会话内逐枚唯一（反仿写的本体），
 * ≈2 tok。形 `[trunc·<seq>]`（2026-12-07 官方 T2 探针 200 实锤；非 `[elided` 族、
 * 非 STUB_PREFIX——与 consolidateTombstones/桩识别判据零相撞）。
 */
export function thinkingHideStub(seq: number): string {
  return '[trunc·' + seq + ']'
}

/**
 * 400 自愈签名：官方文档执法句 "The `reasoning_content` in the thinking mode must be
 * passed back to the API."。判据取两段稳定子串（大小写不敏感），不锁全句——错误体
 * 前缀/引号风格属端点自由。导出为纯谓词供锁与 request-error 臂同源。
 */
export function isThinkingObligation400(message: string | undefined): boolean {
  if (typeof message !== 'string' || message.length === 0) return false
  const m = message.toLowerCase()
  return m.includes('reasoning_content') && m.includes('must be passed back')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
}

/** 深冻结（投影产物与宿主 derive 缓存同纪律；本地实现，零依赖）。 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner)
    Object.freeze(value)
  }
  return value
}

function isReasoningBlock(block: unknown): boolean {
  return isRecord(block) && block['type'] === 'reasoning'
}

/**
 * 纯投影：一条 marker 事件 ⇒ 目标 seq 的改写消息表（last-wins 覆盖先前 marker）。
 * 目标已隐成同形（base 无 reasoning 而 mode='del'）⇒ 跳过（幂等）；mode='stub' 且
 * base 无 reasoning（此前被 del 过 ⇒ 400 自愈翻桩面）⇒ 头插一枚桩块补回字段。
 */
export const thinkingHideProjection: SessionMessageProjection<'plugin:argp/thinking-hide'> = {
  type: THINKING_HIDE_EVENT,
  project(event, context) {
    const messages = new Map<number, unknown>()
    const data = event.data as unknown
    if (!isRecord(data) || !Array.isArray(data['targets'])) return messages as never
    const nodes = new Set<unknown>(context.nodes as readonly unknown[])
    for (const raw of data['targets'] as unknown[]) {
      if (!isRecord(raw) || !isSeq(raw['seq'])) continue
      const seq = raw['seq']
      const mode = raw['mode'] === 'stub' ? 'stub' : raw['mode'] === 'del' ? 'del' : undefined
      if (mode === undefined) continue
      if (!nodes.has(seq)) continue
      const source = context.events[seq - context.baseSeq]
      if (source?.type !== 'assistant/message') continue
      const base = ((context.messages.get(seq as never) as unknown)
        ?? source.data['message']) as Record<string, unknown>
      const content = base['content']
      if (!Array.isArray(content)) continue
      let next: unknown[] | undefined = undefined
      if (mode === 'del') {
        if (!content.some(isReasoningBlock)) continue
        next = content.filter(b => !isReasoningBlock(b))
      } else {
        const stub = { type: 'reasoning', text: thinkingHideStub(seq) }
        const first = content.findIndex(isReasoningBlock)
        if (first < 0) next = [stub, ...content]
        else {
          // 多枚 reasoning 块归并成一枚桩（同 seq 文本相同，重复即噪声）；首枚原位替换。
          // 按下标判首枚（不用引用相等——同一块对象可能在 content 里出现多次）。
          next = []
          for (let i = 0; i < content.length; i += 1) {
            if (isReasoningBlock(content[i])) { if (i === first) next.push(stub); continue }
            next.push(content[i])
          }
        }
      }
      messages.set(seq, deepFreeze({ ...base, content: next }))
    }
    return messages as never
  },
}

/** debug 行（不进 UI：本批零回执，用户契约裁定——普通摘要也不提 thinking）。 */
export function thinkingHideDebugLine(stats: {
  del: number; stub: number; slot: number; skipped: number; stubMode: boolean; markerSeq: number | null
}): string {
  return '[argp-hide-thinking] del=' + stats.del + ' stub=' + stats.stub
    + ' slot=' + stats.slot + ' covered=' + stats.skipped
    + ' mode=' + (stats.stubMode ? 'stub' : 'del')
    + ' marker=' + (stats.markerSeq ?? 'none')
}
