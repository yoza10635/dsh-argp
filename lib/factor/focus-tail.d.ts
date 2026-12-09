/**
 * 焦点尾窗计划（纯函数）：焦点整轮 → 尾窗收窄的降级计划面。
 *
 * 自 `factor/engine.ts` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：本尊即顶层纯函数，
 * `FocusTailPlan` + `planFocusTail` 原文搬家）。消费方 = `decide` 焦点降级臂与
 * `plan-thinking-hide.ts`；engine 保留 import + re-export（测试既有 import 路径
 * 不变，锁面零改动）。除 `Atom` 类型外零依赖——叶子模块，import 图零回边。
 */
import type { Atom } from '../argp-types.ts';
export interface FocusTailPlan {
    /** 是否触发降级（最新轮 A/R 占比 ≥ 阈值且该轮协议组数 > cap）。 */
    escalated: boolean;
    /** 降级后的焦点原子集（最新 cap 组 A + 全部 live R）；未降级时为空集。 */
    focusSeqs: Set<number>;
    /** 焦点区内（最近 focalTurns 轮）协议组总数（遥测）。 */
    groupCount: number;
    /** 最新轮协议组数（触发判据原料）。 */
    latestTurnGroupCount: number;
    /** 最新轮 A/R 字节 / 全部 A/R 字节。 */
    latestTurnShare: number;
    /**
     * A1 降级带候选（2.2.1 包二，**仅非升级态**）：超出焦点名额的组（barrier/附件组豁免
     * 不占名额；open 区组不入带）。本函数只管位置与组形；**事实门**（全组 defined R 均
     * 被 superseded 判死）在 decide 裁决。升级态为空。
     */
    demotedGroups: number[][];
    /** δ·W_eff 收缩后本笔实际生效的名额数（遥测；窗未知 = 固化 N）。
     *  注意：升级态 cap=10 路径获胜，本字段仍是 δ 折算值（计算先于 cap 分流）——
     *  纯计算量非生效量；升级态 demotedGroups=[] 且 [argp-quota] 行不发（band=0），
     *  观察哨不会读到幻影名额。 */
    quotaUsed: number;
}
/**
 * 焦点尾窗规划（2026-11-13 用户裁定）：**只在最新轮自身过大时**把焦点从整轮
 * 降级为该轮最新的至多 `cap` 个 A+R 协议组。正常轮（占比 <阈值或组数 ≤cap）
 * 原样返回 escalated=false，硬保护/组剪/排序全部走现行 turn 判据（零行为变化）。
 *
 * 判据用 A/R 字节占比作代理（本轮真实 token 密度未知；用户原话"最后一轮上下文
 * 占比超过已有的一半"）。组按 A 的 surface 位置排序，取最新 cap 组；焦点集含
 * A 与其全部 live R（闭包，组不拆分）。
 *
 * 2.2.1 包二（A1）追加：非升级态下产出**降级带候选**（超出焦点名额的旧组）——
 * 位置门放宽，事实门（superseded 判死）在 decide 裁决；升级态走原 cap 路径字节不变。
 */
export declare function planFocusTail(atoms: readonly Atom[], surfaceSeqs: readonly number[], opts: {
    protectFromTurn: number;
    cap: number;
    latestTurn: number;
    shareThreshold: number;
    /** A1 名额（2.2.1）：非升级态硬保护的尾部组数 N（δ 收缩前上界）与折算参数。 */
    quotaGroups: number;
    openTurn: number | null;
    charsPerToken: number;
    /** 附件 R 的 seq（barrier 面）：附件组豁免——不占名额、永不入降级带。 */
    attachmentSeqs: ReadonlySet<number>;
    quotaBudgetRatio: number;
    /** W_eff（token）；未知/≤0 ⇒ 名额不收缩（manual 无快照回退 N）。 */
    windowEffTokens?: number;
}): FocusTailPlan;
