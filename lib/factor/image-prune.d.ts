/**
 * 图剪本体（image-prune 设计稿 v5 §3/§4／c4 批）：压缩事务内、组剪决策之前的
 * pruner 步——面 tool/result 原子的 image 块原位换成路径桩文本行（§4 形制经
 * {@link buildImageStub} 单点产出），同调用后续 decide/组剪看到的是桩后的面
 * （C2 面视图旗翻自然生效：桩形 hasAttachment=false，R 自此可入组剪/R-only）。
 *
 * 发射形=**原位单节点 replace**（clone 只改 content，callId/id/source 逐字保留，
 * sourceEventSeqs=[本体]）：非剪枝事务外形，释放由后续组剪/slim 记账——c2 夹具
 * 同款且已过宿主 V4 strict 加载锁（factor-image-prune-c2 O4）。开轮门控
 * （detectOpenTurn 拒发）循 slim 两通道 2.2.2 教训：轮间隙无合法表达 ⇒ 整步跳过。
 *
 * 保留闸（§3，缺省保守向——宁可少剪）：
 *  - ①现场轮：open 轮（a.turn ≥ openTurn）与焦点轮（a.turn ≥ protectFromTurn，
 *    turn 制现行焦点线；尾窗降级态 focusSeqs ⊆ 本集合，恒保守不放宽）不剪；
 *  - ②找回族：{@link isRecallViewTool}（召回三件套 + read_image）无条件豁免——
 *    open 轮豁免已被①包含，本闸的价值在闭轮后跨轮豁免（轮闭的 read_image/召回
 *    副本=找回证据在场，slim-arrived 无条件豁免同源口径）；
 *  - ③每事务限额：回收估算 ≤ 声明窗 × {@link IMAGE_PRUNE_RECLAIM_RATIO}，
 *    最旧先剪（turn 升序、同轮面序），装不下即停（不跳拣，序完整）；不设龄闸；
 *  - ④file 块永不剪：候选收集走 collectImageBlocks（只认 type:'image'，
 *    attachment:file 预留位不在此域）。
 *
 * 视觉 token 估=**披露启发式**（官方 LlmImageRequestPricing 是 adapter 侧异步面，
 * 非本步可同步取）：有 dims 按瓦片面积 `max(85, ceil(w*h/750))`、无 dims 平
 * {@link IMAGE_VISUAL_TOKENS_FALLBACK}；§8.2 实测定标前以此账面（审计披露）。
 * 幂等由构造成立：桩形无 image 块 ⇒ 收集面天然为空，同面二次调用零发射。
 */
import type { Session } from '@deepseek-ai/dsh-session';
import type { PruneTxHost } from '../prune-tx.ts';
import type { SeqSet } from '../seq-bitset.ts';
import { type ImagePathResolver } from './image-projection.ts';
/** 闸③限额比例：每笔压缩事务回收估算 ≤ 声明窗 × 本比例（设计稿 §3 固定比例）。 */
export declare const IMAGE_PRUNE_RECLAIM_RATIO = 0.25;
/** 无 dims 图块的平估视觉 token（披露常数；§8.2 实测前口径，主流定价带保守上界）。 */
export declare const IMAGE_VISUAL_TOKENS_FALLBACK = 1000;
/** 有 dims 图块的瓦片面积估（Anthropic 同款 tile 式：max(85, ceil(w·h/750))）。 */
export declare function estimateImageVisualTokens(ref: Record<string, unknown>): number;
/** 窄宿主（循 SlimEmitHost 先例：engine 成员同名的结构子集，调用方直传）。 */
export interface ImagePruneHost {
    host: Pick<PruneTxHost, 'atomize' | 'log' | 'stateOf'>;
    /** shadowed 集（组剪已带走的原子不在候选面）。 */
    shadowedSeqs(session: Session): SeqSet;
    /** c4 路径 resolver 装配位（官方同款，缺席=无路径兜底桩）；ArgpEngine.ctx 接线。 */
    imageAttachmentAccess?: () => ImagePathResolver | null;
}
export interface ImagePruneOutcome {
    /** 被 replace 的 R 原子数（面 seq 计数）。 */
    replacedAtoms: number;
    /** 被桩替换的 image 枚数。 */
    prunedImages: number;
    /** 本笔回收估算 tokens（闸③口径：视觉估 − 桩文本估，逐枚净和）。 */
    reclaimTokens: number;
    /** 闸③本笔限额 tokens（遥测）。 */
    budgetTokens: number;
}
/**
 * 图剪步主入（compactIfNeeded 内、decide 之前调用；行臂闸内建——行关=空转零日志，
 * 与 slim-arrived 行闸同款 boot 期静态纪律）。异常由调用方兜（引擎薄方法 try/catch），
 * 本函数内部发射级异常逐枚吞并 warn（单枚坏形不炸整步）。
 */
export declare function imagePruneStepPlan(host: ImagePruneHost, session: Session, opts: {
    windowTokens: number;
    protectFromTurn: number;
}): ImagePruneOutcome;
