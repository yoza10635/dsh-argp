/**
 * 引擎 hooks 挂载面（B2-1 拆分产物，治理 2026-12-09 §B2 三缝之一：hooks 挂载）。
 *
 * 本文件收编原 `argp-engine.ts` 构造器里的五个宿主事件监听器（2026-12-09 搬家批，
 * 行为逐字节冻结，仅 `this.`→`host.`）：
 *   ① session/event —— 声明窗缓存 / 外来事务实证 / 缓存审计+隐思考闩 / usage 真锚
 *      + 钳制双闸门判定（只写标志）/ max-tokens 触发臂（TRG-21 三形消歧，
 *      只写标志＋plateau 经 §A 降档）/ 溢出重试计数复位；
 *   ② agent/status —— idle 复位重试计数；
 *   ③ agent/request-error（0.3.x）/ agent/request-finish（0.4.x）—— 思考义务 400
 *      自愈 / observedCap 学习 / 溢出恢复事务；
 *   ④ agent/request —— 声明输出预算捕获（钳制护栏判据的 L2 半）；
 *   ⑤ agent/pre-step —— 五步序与互斥（B2-2 拆出 `engine-trigger.ts`，本文件末尾
 *      委托注册——注册顺序=原构造器顺序不变）。
 * 计划接线缝后续批拆（B2-3）；本缝之外零触碰。
 *
 * 循环 import 规约（ratchet 9 面）：本文件**只**依赖 dsh 包与叶子模块，绝不 import
 * 组合根 `argp-engine`；引擎经 `installEngineHooks(ctx, this as unknown as
 * EngineHooksHost)` 单向注入（窄 host 模式先例：ArgpStatusHost / LifecycleHost /
 * BudgetHost——编译期窄接口断言、运行时同一实例，类上 private 成员经结构窄接口访问）。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction';
import type { Session } from '@deepseek-ai/dsh-session';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { type EgressLineMode, type FactorEngine, type SlimMode } from './factor/engine.ts';
import { type ModelThresholdResolution } from './model-threshold.js';
import type { SessionRuntimeState } from './session-state.js';
/**
 * §A：从 400 溢出报文里解析**真实上下文上限**（observedCap）。只在报文带了明确
 * 数字上限时返回；pi-ai 通用文案（"detected context overflow"，无数）返回 undefined
 * ⇒ 调用方保留声明窗（行为不变）。返回的是模型窗（token），取报文里的"上限"侧数字。
 * 导出供单测（B2-1 起定义在挂载面；argp-engine 下行 re-export 维持公共 API）。
 */
export declare function parseObservedContextCap(message: string | undefined): number | undefined;
/**
 * 挂载面的窄 host 契约：四个监听器用到的引擎成员 + 触发面委托所需的超集
 * （pre-step 五步序的 `PreStepTriggerHost` 是其子集，结构类型直接传入）。由组合根以
 * `this as unknown as EngineHooksHost` 注入（结构访问运行时同一实例；成员在引擎类上
 * 的可见性以类侧为准，本接口只做编译期窄化断言）。
 */
export interface EngineHooksHost {
    log: {
        info: (msg: string) => void;
        warn: (msg: string) => void;
        error: (msg: string) => void;
    };
    /** 声明窗口缓存（request/context 事件写入；bindSession 冷扫回填）。 */
    declaredContextWindows: WeakMap<Session, number>;
    /** 与 declaredContextWindows 同源的最近 `request/context` 模型键（`provider/model`）。 */
    declaredWindowModels: WeakMap<Session, string>;
    /** §A observedCap（数字型 400 报文学习，更小者胜）。 */
    observedContextWindows: WeakMap<Session, number>;
    /** 学习到 observedCap 时的模型键（会话内切模型时避免串用旧模型上限）。 */
    observedWindowModels: WeakMap<Session, string>;
    /** 本次请求声明的输出预算（agent/request 捕获，可兑现线档② + 钳制护栏判据 L2 半）。 */
    requestMaxTokens: WeakMap<Session, number>;
    /** 2.8.0：宿主 fitOutputCap 实际降额（finish.maxTokens）；钳制受害者实锤 + ε 校准。 */
    loweredRequestMaxTokens: WeakMap<Session, number>;
    /** 2.8.0：可兑现线欠估校准倍率（每 lowering +1，上限 4）。 */
    egressMarginBoost: WeakMap<Session, number>;
    /** TRG-21：上一枚 max-tokens 占用样本（plateau 坐实用，max-tokens-arm.ts）。 */
    maxTokensPlateau: WeakMap<Session, number>;
    /** session → 最近一次溢出恢复的 agent（成功后复位计数用）。 */
    overflowAgents: WeakMap<Session, Agent>;
    /** context-overflow 恢复：每 agent 重试计数。 */
    overflowRetries: WeakMap<Agent, number>;
    maxOverflowRetries: number;
    /** 会话态桶（溢出回收身分 compactRecoveryKind 瞬态位在桶内，session-state.ts）。 */
    stateOf(session: Session): SessionRuntimeState;
    noteForeignCompaction(session: Session, compactionId: string, turn?: number | null): void;
    /** 记录一次成功的压缩事务收尾（compaction/end 无 error ⇒ 事务游标+隐思考闩）。 */
    noteCompactionEnd(session: Session, event: unknown): void;
    recordCacheSample(session: Session, event: unknown, usage: {
        inputTokens?: number;
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
    }): void;
    effectiveWindowFor(session: Session): number;
    postPruneProjection(session: Session, extraTokens?: number): number;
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
    emitThinkingHide(session: Session, st: SessionRuntimeState, force?: boolean): void;
}
/** 把五个宿主事件监听器挂到 ctx 上（组合根构造器调用；挂载顺序=原构造器顺序）。 */
export declare function installEngineHooks(ctx: Context, host: EngineHooksHost): void;
