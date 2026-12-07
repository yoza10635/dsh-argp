/**
 * 用户可见的压缩回执文案（2026-11-27）。
 *
 * 原则：`compaction/summary.summary[].text` 会直接显示在会话 UI 的压缩节点上，读它的人
 * 是「装了插件的普通用户」，不是插件开发者。所以这里**只说人话**：
 *  - 不出现 §编号、墓碑、surface、原子、sourceEventSeqs、0-LLM 之类内部术语；
 *  - 进 UI 的数字只有**用户可自证的量**（条/次/段计数、N/TOTAL、占比 %）；**释放量估算
 *    不进 UI**（2026-12-07 裁定）：`estimateSurfaceRelease` 与下一次真实请求的 prompt
 *    降幅同阶，却与宿主 token-meter 的即时降幅不同阶（÷4 口径、下一发 usage 才回锚）——
 *    用户对照 UI 读数必「对不上」，一句不准连累找回承诺句的信任面；精确账目只进 debug 行；
 *  - 永远带上「原文还在、可以逐字找回」这句——这是用户真正关心的安全感。
 *
 * 开发者要的精确口径（surface 记账 / 历史体量 / 区间数）留在 `host.log.info` 的 debug 行，
 * 不进 UI。
 */
import type { Session } from '@deepseek-ai/dsh-session';
/** 压缩回执的事务类型（与 prune-tx 的 summaryKind 逐字对齐；in-place-slim = 大原子
 *  原位瘦身独立事务，不删节点只剪中段；原 kind 名 'retention-slim' 随随剪案退役更名，
 *  用户文案逐字未动）。1.x 图臂的 'graph-prune' 已随 factor-only 引擎退役——生产四个
 *  `pruneIntervals` 调用点全显式传 kind，该缺省不可达，故一并删除（历史日志里已落盘的
 *  回执是写死文本，无回读路径，不受影响）。 */
export type ReportKind = 'tombstone-merge' | 'factor-prune' | 'factor-prose' | 'injection-dedupe' | 'in-place-slim';
/**
 * 本次从可见上下文里拿掉的 token 量（**净释放**，CJK 自适应估算）。
 *
 * 口径说明（2026-11-27 rev-search 复核修正——原文档把因果说反了）：
 *  - 本函数 = 被替换节点的**全部文本面**（含 reasoning 与工具结果，`rawEventFaces` 口径）
 *    ÷ CJK 自适应密度，再**减去新检查点自身的回填价格**；
 *  - 它与**下一次真实 provider 请求的 prompt 降幅**同阶（实测：估算 ≈19.4 万 vs usage 实测
 *    194,285），因为 reasoning 与工具原文确实会从 prompt 里消失；
 *  - 它**不等于**压缩瞬间 UI「上下文使用量」的即时降幅——那个走宿主 token-meter 的
 *    `deltaTokens = 检查点价格 − shadowedTokenCount`（÷4、且 `iv.chars` 经 atomize 排除
 *    reasoning，`constants.ts:42`），要等下一发真实 usage 才回锚到我们这个量级。
 *  所以文案只能说"移出/释放了约 X 历史"，不能说"你的使用量会降 X"。
 */
export declare function estimateSurfaceRelease(session: Session, seqs: readonly number[], addedText?: string): number;
export interface ReportStats {
    /** 事务涉及的原子/节点数（debug 口径；散文「段」也以它为准，已剔除检查点桩）。 */
    count: number;
    /** 区间数（归并事务兼作"并成几条"）。 */
    intervals: number;
    /** 工具调用次数 = R 原子数（组剪的用户计数；用 count 会把 A+R 一起数成 2 倍）。 */
    toolCalls?: number;
    /** 本次释放的 token 净估算（estimateSurfaceRelease）。 */
    releaseTokens: number;
    /** 手动 /compact 份额上下文（2026-12-07 裁定）：剪枝前一次性快照的工具面占比（0-1）。
     *  有值 = 手动回执，前导「工具内容占比 X%（低于/不低于 50%）」；缺省 = 自动路径，
     *  factor-prune/factor-prose 回执逐字节不变（份额判据是手动语义，自动文案不附会归因）。 */
    toolShare?: number;
    /** 手动剪枝分母：事务开始时在面（非桩）工具调用总数，与 toolCalls 组成「已剪 N/TOTAL」
     *  ——回答「为什么才剪这些」（焦点/附件/硬保护仍在分母里）。 */
    toolCallsVisible?: number;
}
/**
 * 压缩回执的用户文案。句式统一为「做了什么 + 原文还在」——释放量估算从句 2026-12-07 整体撤出 UI
 * （估算与宿主 token-meter 即时降幅不同阶，见文首原则；精确账目在 debug 行的 surface_release_est）。
 *
 * 计数口径纪律（2026-11-27 rev-search 复核）：用户读到的"次/段/条"必须与他的心智模型同量纲
 * ——组剪的 atoms 含 1 枚 A + n 枚 R，直接报 atoms 会把一次调用说成"2 处工具调用"（约 2× 虚高），
 * 故组剪用 `toolCalls`（R 原子数）；散文 atoms 含被吞并的旧检查点，故由调用方剔除 X 后再传 count。
 */
export declare function compactionSummaryText(kind: ReportKind, stats: ReportStats): string;
/** 开发者 debug 行（host.log.info）：保留精确口径，不进 UI。 */
export declare function compactionDebugLine(kind: ReportKind, stats: ReportStats, extra: {
    shadowedTokenCount: number;
    historyTokens: number;
    historyChars: number;
    originEvents: number;
    capped?: boolean;
}): string;
