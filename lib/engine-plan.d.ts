/**
 * 计划接线（B2-3 拆分产物，治理 2026-12-09 §B2 三缝之一：`compactIfNeeded` 族调用面）。
 *
 * 本文件收编原 `argp-engine.ts` 组合根的 `compactIfNeeded`（pressure/overflow 双信号
 * 计划接线：分派快照 → `compactByDispatchPlan` 判据表主权发射）与私有
 * `compactByDispatch`（§B-2b 接管事务：形态发射 + churn 抑制 +
 * terminal-b6 计数）——2026-12-09 B2-3 搬家批，行为逐字节冻结、零语义改动（本尊为
 * `this`⇒`host` 机械替换 + 去缩进两格，抄本脚本拷贝零转录）。发射/抑制/计数语义
 * 以既有锁面为裁判；组合根只留 override 委托（`this as unknown as CompactPlanHost`
 * 一张契约，循 `ArgpStatusHost`/`LifecycleHost`/`BudgetHost` 窄宿主先例）。
 *
 * C1 退役批（2.5.0，治理 2026-12-09 §C1）：接管成为唯一世界——旧 factor 分发
 * 发射通路（原 off/shadow 世界的组剪→native→闸二浓缩→note 序列）与影子决策
 * 文件 sink 整体退场，分派决策无条件走接管事务；决策缺失兜底 prune-only 不变。
 *
 * 循环 import 规约（ratchet 9 面）：本文件只依赖叶子模块（dispatch/prose-condenser/
 * engine/session-state）、运行时缝 session-lifecycle（rebindAfter 回绑缝，单向零回边）
 * 与 dsh 包，绝不回指组合根。
 */
import type { CompactionAgentContext, CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction';
import type { Session } from '@deepseek-ai/dsh-session';
import { type DispatchDecision } from './factor/dispatch.ts';
import { type ProseCondenser } from './factor/prose-condenser.ts';
import type { FactorEngine } from './factor/engine.ts';
import type { SessionRuntimeState } from './session-state.js';
/**
 * 计划接线的窄 host 契约：compactIfNeeded 族用到的引擎成员——恒为组合根成员子集，
 * 以 `this as unknown as CompactPlanHost` 结构类型直传，组合根注入链一张契约不变。
 */
export interface CompactPlanHost {
    log: {
        info: (msg: string) => void;
        warn: (msg: string) => void;
        error: (msg: string) => void;
    };
    yieldedByPreset(session: Session): boolean;
    bindSession(session: Session): void;
    resolveScaledBudgets(agent: CompactionAgentContext): Promise<{
        windowTokens: number;
        retainTokens: number;
        declaredKnown: boolean;
    }>;
    readonly reserveTokens: number;
    measureTokens(session: Session, extraTokens?: number, legacyPlain?: boolean): {
        contextTokens: number;
        surfaceTokens: number;
        source: 'anchored' | 'tokenMeter' | 'config' | 'chars';
    };
    effectiveWindowFor(session: Session): number;
    b6RiskSummary(session: Session): {
        declaredWindow: number;
        nonPrunableTokens: number;
        ratioPct: number;
        warn: boolean;
    };
    prose: ProseCondenser;
    liveCharsPerToken(session: Session): number;
    factor: FactorEngine;
    stateOf(session: Session): SessionRuntimeState;
    nativePruneToolResults(session: Session): {
        pruned: number;
        charsRemoved: number;
    };
    refreshFactorNoteSafe(agent: CompactionAgentContext): Promise<void>;
    /**
     * 接管事务臂（§B-2b）：调用点保持原 `this.compactByDispatch(…)` 形——类侧委托
     * `compactByDispatchPlan`，测试实例 patch（dispatch-takeover 形态注入钩）语义不变。
     */
    compactByDispatch(agent: CompactionAgentContext, session: Session, decision: DispatchDecision, windowTokens: number, retainTokens: number, incomingTokens: number, signal: AbortSignal): Promise<CompactionResult | null>;
}
export declare function compactIfNeededPlan(host: CompactPlanHost, agent: CompactionAgentContext, trigger: CompactionTrigger, signal: AbortSignal, 
/** 本步已 claim 未落盘的 user 消息估值（轮初专用；其余调用点省略）。 */
incomingTokens?: number): Promise<CompactionResult | null>;
/**
 * §B-2b 接管事务（C1 退役批后唯一发射通路）：按分派形态发射，双闸主权在判据表。
 * 公共前缀：结构去重（宿主再注入旧副本回收，0-LLM）。形态语义：
 *  - prune-only → 组剪 + native 收紧，**不调**浓缩链；
 *  - summarize-then-prune → 先浓缩（dispatchApproved + 分派器输出预算）→ **复测**，
 *    仍有 deficit 才补组剪（§B 定稿：复测判据，不凭决策时的旧 deficit）；
 *  - summarize-only → 只浓缩；
 *  - terminal-b6 → 会话级连续计数：≥3 轮不空转（去重 + 上报，不再组剪），
 *    否则降级求生组剪（能减一点是一点）；
 *  - none → 如实上报（below-retain 不该进到这里 / stop+report）。
 * note 刷新沿用现不变量：有真事务才刷（空转不动 surface）。
 */
export declare function compactByDispatchPlan(host: CompactPlanHost, agent: CompactionAgentContext, session: Session, decision: DispatchDecision, windowTokens: number, retainTokens: number, 
/** 本步已 claim 未落盘的 user 消息估值——必须与出口闸/进入判据**同口径**计入，
 *  否则每笔事务系统性欠剪「本轮启动量」一档（工具域实锤：残留高一档 → 出口闸
 *  再触发 → 入账笔数与累计驱逐翻倍，read 35→27）。 */
incomingTokens: number, signal: AbortSignal): Promise<CompactionResult | null>;
