import type { PruneScore, RTags } from './types.ts';
/** 硬保护判据位（§2.3 第一层；引擎注入，任一 true 即保护）。 */
export interface HardFlags {
    /** 失败无后继 R。 */
    failureNoFollowR?: boolean;
    /** open/sticky 交集区成员（保护向：open 也算）。 */
    stickyMember?: boolean;
    /** 附件/非文本。 */
    attachment?: boolean;
    /** 焦点轮非再生 R*（条件保护：焦点 ∧ containment<满覆盖，离开焦点即入排序）。 */
    focalNonRegenerable?: boolean;
}
export interface ScoreInput {
    rootSeq: number;
    turn: number;
    currentTurn: number;
    tags: RTags;
    hard?: HardFlags;
    /** 可再生性证明（引擎 fs 验"文件未变"；undefined=未知=保守不可再生）。 */
    regenerable?: boolean;
    /** staleness 覆盖证明（后续全量读 ⊇ 本读范围；部分读永不覆盖——引擎侧配反例）。 */
    superseded?: boolean;
    /** 焦点（标签 ∈ 焦点标签集；undefined=保守按焦点）。焦点通道自此恒布尔
     *  （三值焦点带 §2.5 v1.1 的 tiered 通道已随 T-3 臂退役 2026-11-30）；
     *  ★ `focal === false ? 0 : 1` 的严格相等语义保持。 */
    focal?: boolean;
}
export interface ScoredEntry {
    rootSeq: number;
    score: PruneScore;
}
export declare function computeScore(i: ScoreInput): PruneScore;
/** 字典序比较（§2.3 序）：负 = a 先剪。硬保护位绝不入区、证明/焦点桶门在最前，
 *  ④轮龄旧者先、⑤size 大者先、tie rootSeq 升序（缺失值保守档由 computeScore 给）。 */
export declare function compareForPrune(a: ScoredEntry, b: ScoredEntry): number;
export interface PrunePlan {
    /** 已按目标释放量截断的剪枝序列（§2.3 序；未达目标时为全量 + shortfall）。 */
    pruneOrder: number[];
    hardProtected: number[];
    /** 目标未达成量（降级链：少剪 + 告警上报，永不放宽判据换名额）。 */
    shortfallChars: number;
    /** 净释放核算量（shadow 成员按全量；2026-11-30 随 C10 夹剪臂退役，无净收益分账）。 */
    releasedChars: number;
}
/**
 * 排序 + 目标释放量选择。targetReleaseChars 是**下界**（retain 目标：释放不足
 * 则爆窗），按序取到累计 ≥ 目标即止（含首个越界项——不回头少剪）。
 * 全取仍不可达 ⇒ 如实给 shortfallChars（§2.3 降级链：少剪 + 告警），
 * 目标量选择段里硬保护成员**任何压力下都不入 pruneOrder**（soft 集天然不含 hard）。
 *
 * `forcedFirstSeqs`（P6-③ 裁定 3）：强制先行段——中断轮半截 A + 孤儿工具对等协议残渣，
 * 无视目标量下次压缩必驱逐（"驱逐时机=下次压缩"）。与 soft 求交去重（同一 seq 不两段入账）。
 * 协议通道可携带硬保护成员（注释纠偏批 2026-12-11，上句「任何压力下」限目标量选择段）：半截 A 的已应答 R 即便带 attachment/focal/sticky
 * 位亦随行同去——留孤儿 R = provider 400 同级形态，协议正确性 > 内容保护（与裁定 2 召回摘 hard 同形）；此类枚同现 pruneOrder 与 hardProtected，以前者为驱逐真相。
 *
 * （C10 夹剪三态归位已随臂退役（2026-11-30）——原位瘦身（in-place-slim，缺省开）在
 * 落地时机覆盖同一收益面；git 历史可考。）
 */
export declare function planPrune(entries: ScoredEntry[], opts?: {
    targetReleaseChars?: number;
    forcedFirstSeqs?: number[];
}): PrunePlan;
