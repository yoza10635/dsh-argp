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
    /**
     * tiered 模式焦点文档全枚 hard（§2.5 用户裁定"本轮涉及 document ⇒ 含该因子原子
     * 全部保留"；spike52 处理感知重读 50.0% vs 8.4% 背书）。与 focalNonRegenerable
     * 互斥使用：flat 只设后者，tiered 只设前者（裸 errorcode 焦点已按 v1.2 降出 hard）。
     */
    focalDocStrong?: boolean;
    /**
     * tiered v1.3：err 签名 exemplar hard——会话内同签名（code×file|cmd，v1.2 路由：
     * 仅 tool 的裸码走词表）复发 ≥2（n=1=100% 假捆绑，用户裁定）⇒ **只保最新一枚**；
     * 同因子后续成功 R ⇒ 释放（spike53：29% 组已 superseded）。flat 恒 false（逐枚 sticky 现行为）。
     */
    errSignatureHard?: boolean;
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
    /** 焦点（标签 ∈ 焦点标签集；undefined=保守按焦点）。flat 布尔通道。 */
    focal?: boolean;
    /**
     * 三值焦点带（§2.5 v1.1：0 none / 1 medium 命令面 / 2 strong 文档面；tiered 通道）。
     * 给了就优先于 focal 布尔。★ `focal === false ? 0 : 1` 的严格相等回退只适用于布尔。
     */
    focalBand?: 0 | 1 | 2;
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
 * 硬保护成员**任何压力下都不入 pruneOrder**。
 *
 * `forcedFirstSeqs`（P6-③ 裁定 3）：强制先行段——中断轮半截 A + 孤儿工具对等协议残渣，
 * 无视目标量下次压缩必驱逐（"驱逐时机=下次压缩"）。与 soft 求交去重（同一 seq 不两段入账）。
 *
 * （C10 夹剪三态归位已随臂退役（2026-11-30）——原位瘦身（in-place-slim，缺省开）在
 * 落地时机覆盖同一收益面；git 历史可考。）
 */
export declare function planPrune(entries: ScoredEntry[], opts?: {
    targetReleaseChars?: number;
    forcedFirstSeqs?: number[];
}): PrunePlan;
