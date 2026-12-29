/**
 * pre-step 两闸缝（外部结构审计 P2「三闸语义同族未拆成第四缝」，C1 合并批 2.5.0 落地）。
 *
 * 原 `engine-trigger.ts` 五步序里的压力逃生口/出口闸两枚容量驱动自动闸（语义同族：
 * 都在 pre-step 读容量信号、直调压缩事务、与对方互斥）沿 B2 搬家批纪律拆出本文件
 * ——2026-12-13 搬家，行为逐字节冻结、零语义改动（本尊为去缩进两格的脚本拷贝，
 * 注释随本尊搬家）。第三闸（浓缩闸二 condenseGate）已随 C1 退役批整枚退场，
 * 本缝只剩两闸；互斥条款（审查 F5：PRESSURE hatch 与 EGRESS 各管各的对照世界）
 * 原样保留。锁面 EG- 系为裁判（pre-step 经 installPreStepTrigger 委托，调用链不变）。
 *
 * 循环 import 规约（ratchet 9 面）：本文件只依赖叶子模块（factor/engine）与 dsh
 * 类型边，绝不回指触发面/挂载层/组合根。
 */
import type { CompactionAgentContext } from '@deepseek-ai/dsh-compaction';
import type { PreStepDecision } from '@deepseek-ai/dsh-agent';
import { type EgressLineMode } from './factor/engine.ts';
import type { ModelThresholdResolution } from './model-threshold.js';
/**
 * 两闸的窄 host 契约：pressure hatch 与出口闸用到的引擎成员——恒为
 * `PreStepTriggerHost`（engine-trigger.ts）的子集，触发面以结构类型直接传入，
 * 组合根注入链一张契约不变。
 */
export interface PreStepGatesHost {
    log: {
        info: (msg: string) => void;
        warn: (msg: string) => void;
        error: (msg: string) => void;
    };
    incomingTokens(messages: readonly unknown[]): number;
    pressureTriggerEnabled: boolean;
    factorPressure(agent: CompactionAgentContext & {
        steer(message: unknown): unknown;
    }, incomingTokens?: number): Promise<void>;
    /** 压缩阈值实时值（volatile thunk / 裸值两态兼容；0 或缺省 = 关）。 */
    readonly compactionThreshold: number;
    /** 按本次请求实际模型解析生效压缩阈值（Issue #10；含命中规则来源）。 */
    resolveEgressThreshold(agent: CompactionAgentContext): ModelThresholdResolution;
    egressGate(agent: CompactionAgentContext, signal: AbortSignal, incomingTokens: number, lineRatio?: number | null, lineMode?: EgressLineMode, thresholdRule?: ModelThresholdResolution): Promise<boolean | 'blocked'>;
}
/**
 * 跑压力逃生口 → 出口闸（顺序即语义，互斥门控在闸内）。
 * @returns 非 null = 出口闸硬拒（宿主 PreStepDecision），调用方必须原样转发并
 *   跳过后续步（尾侧隐思考与 next() 都不许走——原返回位形逐字保留）。
 */
export declare function runPreStepGates(host: PreStepGatesHost, agent: CompactionAgentContext & {
    steer(message: unknown): unknown;
}, messages: readonly unknown[], signal: AbortSignal): Promise<PreStepDecision | null>;
