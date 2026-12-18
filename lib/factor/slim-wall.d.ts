/**
 * 墙时机夹剪通道本尊（wall 案；调用方 = engine compactIfNeeded 出口闸前臂）。
 *
 * 自 `factor/engine.ts` `FactorEngine.slimWall` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：
 * `this.`⇒`host.` 机械替换 + 去缩进两格；docblock 随本尊搬家）。发射经
 * `emitSlimTxPlan(host, …, 'wall')` 直传（无 patch 钩，不留契约臂）。
 * 窄宿主 = engine 成员同名的结构子集；import 图零回边。
 */
import type { Session } from '@deepseek-ai/dsh-session';
import type { SeqSet } from '../seq-bitset.ts';
import { type SlimEmitHost } from './slim-emit.ts';
export interface SlimWallHost extends SlimEmitHost {
    /** 瘦身档位读侧（ZK1：env 唯一通道；与 engine `SlimMode` 同字面）。 */
    cfg: {
        slimMode: 'off' | 'arrived';
    };
    shadowedSeqs(session: Session): SeqSet;
}
/** 墙鲜面保护线原料（issue #9 根修）：由 compactIfNeeded 透传 decide 同源的组剪保护线。 */
export interface SlimWallFresh {
    /** 组剪保护线（turn ≥ 此值 = 焦点硬保护区；+Infinity = 该会话无焦点保护形）。 */
    protectFromTurn: number;
    /** 最新轮（有原子的）；缺省时以 openTurn 自推（直调测试面）。 */
    latestTurn?: number;
}
/**
 * 墙时机夹剪（wall 案，2026-11-30）：工作集族大 R 的截断时机补位。
 *
 * 为什么需要：落地层对工作集族（read/write/edit/grep/glob，working-set-tools.ts
 * 单一事实源）豁免——pre-step 即桩会让模型**从未见过**刚请求的内容，而该内容正是
 * 下一步动作的操作数。豁免把截断时机推到压缩触发；但组剪本体只做「整枚离场/整枚
 * 保留」两极，保留集里的大 R 会以全量形态压面 ⇒ 本笔在组剪事务之后（或无可剪
 * 区间兜底面）对**当前留存集**的工作集族大 R 就地夹剪（CLIP_SHAPE 头尾桩 + 标记
 * + 双栖可召回），与档案族的整枚剪离场并行，不改变 decide/组剪的任何选择。
 *
 * 契约：
 *  - 时机 = compactIfNeeded 内（压力已触发），slimMode 同闸（off 态零动作）；
 *  - 开轮门控：压缩事务可落在轮间隙（手动 /compact 走 idle maintenance），非
 *    append tool/result 无合法表达 ⇒ detectOpenTurn 拒发（2.2.2 根修教训现役执行）；
 *  - 鲜面地板（issue #9 根修，2026-12-19）：保护线 = min(组剪保护线, latestTurn −
 *    SLIM_WALL_FRESH_TURNS + 1)，**位置线**收编（克隆 turn=0 随位不入剪）——落保护区
 *    （含开区未见面）的候选逐枚跳过；保护线在面上无锚 ⇒ 整笔保守不剪（宁空剪不错剪
 *    鲜面）。首见断言（常态静默）：候选 seq 若仍越过末条 assistant/message（模型未见
 *    而地板漏收）⇒ 逐枚跳过 + warn 探针，防未来保护线语义漂移静默重开 #9 破口；
 *    **日志形 read 例外**（slim-logpath.ts 路径闸，2026-12-19）：日志非操作数，
 *    地板与首见断言皆让位（与 arrived 落地即剪同政）；
 *  - 候选只认工作集族（召回族两侧都不进——落地侧已排除，墙侧同闸）∧ 面存活 ∧
 *    ∉shadowed ∧ ∉已瘦 ∧ 克隆 root=自身 ∧ 无附件 ∧ 文本达瘦身阈；
 *  - 发射形与 arrived 完全同源（emitSlimTx 单事务形），只换日志案别（'wall'）。
 */
export declare function slimWallPlan(host: SlimWallHost, session: Session, fresh?: SlimWallFresh): void;
