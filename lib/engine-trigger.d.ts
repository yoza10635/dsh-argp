/**
 * 触发面状态机（B2-2 拆分产物，治理 2026-12-09 §B2 三缝之一：pre-step 五步序与互斥）。
 *
 * 本文件收编原 `engine-mount.ts` 挂载层里的 `agent/pre-step` 监听器（2026-12-09 B2-2
 * 搬家批，行为逐字节冻结，零语义改动）：让位 → 钳制消费 → 落地瘦身 → 隐思考头侧 →
 * 压力逃生口/出口闸（互斥门控）→ 隐思考尾侧 → next()。五步序的**顺序即语义**
 * （preset 让位先于一切破坏性路径、clamp 消费先于计划通道、头尾两次隐思考消费夹住
 * 本步事务落账），改序=改行为，锁面 TH5/EG-/SL-/RE- 系为裁判。浓缩闸二（CG- 系
 * 独立通道）已随 C1 退役批（2.5.0）退场——正文浓缩主权单点在分派判据表（接管事务）。
 *
 * 注册委托：挂载层 `installEngineHooks` 末尾调本函数——五监听器注册顺序=原构造器
 * 顺序不变（pre-step 恒最后）。两闸（压力逃生口/出口闸）本体在 `engine-gates.ts`
 * （外部结构审计 P2 第四缝，C1 合并批拆出），本文件保持步序与互斥位序的裁判面。
 * 循环 import 规约（ratchet 9 面）：本文件只依赖 dsh 包与叶子模块（engine/gates），
 * 绝不 import 组合根或挂载层。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction';
import type { Session } from '@deepseek-ai/dsh-session';
import { type EgressLineMode, type FactorEngine, type SlimMode } from './factor/engine.ts';
import type { ModelThresholdResolution } from './model-threshold.js';
import type { SessionRuntimeState } from './session-state.js';
/**
 * 触发面的窄 host 契约：pre-step 五步序用到的引擎成员——恒为
 * `EngineHooksHost`（engine-mount.ts）的子集，挂载层以结构类型直接传入，
 * 组合根注入链不变（`this as unknown as EngineHooksHost` 一张契约）。
 */
export interface PreStepTriggerHost {
    log: {
        info: (msg: string) => void;
        warn: (msg: string) => void;
        error: (msg: string) => void;
    };
    stateOf(session: Session): SessionRuntimeState;
    compactIfNeeded(agent: CompactionAgentContext, trigger: CompactionTrigger, signal: AbortSignal, incomingTokens?: number): Promise<CompactionResult | null>;
    bindSession(session: Session): void;
    yieldedByPreset(session: Session): boolean;
    slimMode: SlimMode;
    factor: FactorEngine;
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
    consumeThinkingHide(session: Session): void;
}
/** 把 pre-step 触发面监听器挂到 ctx 上（挂载层 installEngineHooks 末尾委托；原注册位序不变）。 */
export declare function installPreStepTrigger(ctx: Context, host: PreStepTriggerHost): void;
