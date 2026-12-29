/**
 * `/argp` 只读状态命令（2.0 factor-only）。
 *
 * 动机：ARGP 的全部状态（预算、剪枝台账、召回命中）都在引擎实例里，
 * 但此前**没有任何人类可见的出口**——判断"压缩到底生效了没有"只能去翻日志。
 * 本命令把引擎的内观测面搬到一个 `/argp` 上，零模型交互、零副作用。
 *
 * ⚠️ 三条硬边界（设计约束，不是实现细节）：
 *
 * 1. **只读**：handler 只拼文本，绝不触发压缩。手动压缩走宿主官方的 `/compact`
 *    （`@deepseek-ai/dsh-command-compact`，由各 preset 层挂载），它调
 *    `ctx.compaction.compactNow(agent, signal, commandId)` —— 落到的就是本引擎。
 *    再开 `/argp compact` 只是重复入口，还多背一条 `sourceCommandId` 契约面
 *    （铁律 1③），故**不做**。
 *
 * 2. **不新增 boot 期失败面**：宿主命令服务经嵌套 `ctx.inject(['commands'], ...)`
 *    获取（与 `session-lifecycle.registerSettings` 同款）。宿主没有 commands 服务时
 *    inject 回调永不执行 ⇒ 命令静默不注册，引擎其余部分照常工作。
 *
 * 3. **宿主契约不自己复刻**：命令的注册/生命周期（`command/run` ↔ `command/done`）
 *    全部由宿主 `CommandRuntime` 负责，本模块只提供 `{name, description, handler}`
 *    三件套（铁律 3）。测试跑真实 `CommandRuntime`，不 mock。
 *
 * 生命周期事件由宿主写入：每次调用落 `command/run` + `command/done`（log-only，
 * 不进 model surface），与 `/compact` 同口径。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands';
import type { Session } from '@deepseek-ai/dsh-session';
import type { SessionRuntimeState } from './session-state.js';
import type { BudgetHost } from './budget.js';
import { type UiLocale } from './ui-locale.js';
import type { WorldFingerprint } from './env-world.js';
import type { EgressLineMode } from './factor/engine.ts';
import { type ThresholdMatchKind } from './model-threshold.js';
/**
 * 状态行首展示的版本号。**必须与 `package.json` 的 `version` 一致**——
 * `scripts/prerelease-check.mjs` 有断言守着（发版时忘改会直接卡住发布）。
 */
export declare const ARGP_STATUS_VERSION = "2.8.0";
/** 命令名（不带斜杠）。UI 发现列表按此展示。 */
export declare const ARGP_COMMAND_NAME = "argp";
/** 命令描述（发现 UI 的一行说明）。 */
export declare const ARGP_COMMAND_DESCRIPTION = "Show ARGP context-compression status for this session (read-only)";
/** `/argp` 出口闸按模型阈值解析摘要（只读诊断，Issue #10）。 */
export interface EgressThresholdSummary {
    /** 本次解析所用的规范模型键（`provider/model` 或裸 `model`）；未知为 undefined。 */
    modelKey: string | undefined;
    /** 命中的规则类型。 */
    matchKind: ThresholdMatchKind;
    /** 命中的配置键原文（回退全局默认时为 null）。 */
    matchedPattern: string | null;
    /** 出口闸是否开启（`ARGP_FACTOR_EGRESS=0` 时为 false）。 */
    enabled: boolean;
    /** 生效的比例（非 null = 比例线；null = 默认线）。 */
    lineRatio: number | null;
    /** 出口闸线形（ratio / deliverable / occupancy）。 */
    lineMode: EgressLineMode;
    /** 当前有效上下文窗（token；0 = 未知）。 */
    windowTokens: number;
    /** 计算出的触发线（token；null = 未知或关闸）。 */
    lineTokens: number | null;
}
/**
 * 状态渲染所需的引擎切片（窄接口）。
 *
 * 与 `LifecycleHost` / `BudgetHost` 同理：本模块只声明自己要读的字段，经
 * `this as unknown as ArgpStatusHost` 从引擎实例转换而来，不把命令模块反向
 * 耦合到 `ArgpEngine` 这个大类上（也避免测试要构造整个引擎）。
 */
export interface ArgpStatusHost extends BudgetHost {
    /**
     * 会话运行时状态桶（批次 3-2：records/recallCalls/prunedNodeIndex 改按
     * **发起命令的会话**取桶读取——旧字段是引擎焦点桶 getter，多会话下 /argp 显示的是
     * 别的会话的账（跨会话残留））。stateOf 返回完整 SessionRuntimeState（较 BudgetHost
     * 的窄 {resolvedWindowTokens} 型变宽，引擎真身满足）。
     */
    stateOf: (session: Session) => SessionRuntimeState;
    /** 在这些 preset 下引擎不生效（默认 ['minimal']）。 */
    readonly skipPresets: string[];
    /** 引擎当前绑定的会话（可能尚未绑定）。 */
    readonly session: Session | null;
    /** 会话实际运行的 preset id（无 preset 概念时 undefined）。 */
    activePresetOf(session: Session): string | null | undefined;
    /**
     * Issue4：B-6 盲区风险摘要（只读、近似诊断，见 argp-engine.b6RiskSummary）。
     * 可选成员：测试宿主可不实现（缺省=卡面不显示风险行）。
     */
    b6RiskSummary?: (session: Session) => {
        declaredWindow: number;
        nonPrunableTokens: number;
        ratioPct: number;
        warn: boolean;
    };
    /**
     * Issue5：live 面样本混合密度（token→chars 反向换算）。可选成员：缺省时回退
     * charsPerToken 常数密度（测试宿主/旧宿主行为不变）。
     */
    liveCharsPerToken?: (session: Session) => number;
    /**
     * A2：当前世界指纹（env 派生档 + 生效时机 + 显式 env）。可选成员：测试宿主可
     * 不实现（缺省 = 卡面不显示世界行）。
     */
    worldFingerprint?: () => WorldFingerprint;
    /**
     * Issue #10：当前会话出口闸的按模型阈值命中摘要（只读；缺省 = 卡面不显示该行）。
     */
    egressThresholdSummary?: (session: Session, agent?: {
        options?: {
            provider?: string;
            model?: string;
            maxTokens?: number;
        };
    }) => EgressThresholdSummary | null;
}
/**
 * 注册 `/argp`（幂等、可降级）。
 *
 * 与 `registerSettings` 同构：嵌套 inject 拿到 commands 服务后才注册，注册动作
 * 包在 `ctx.effect` 里（返回的 disposer 在插件卸载/重挂载时自动注销命令）。
 */
export declare function registerArgpCommand(ctx: Context, host: ArgpStatusHost): void;
/**
 * 渲染状态文本（分段详单）。纯函数，除 `measureTokens` 的读操作外无副作用。
 *
 * 段数自适应：无意义的段整段省略，宁可少一行也不输出恒为 0 的噪声。
 *
 * 多语言：`locale` 由注册侧每次调用经 `resolveUiLocale` 现取
 * （settings `locale.preference`，缺省/异常回退英文）——设置页切语言后下一条
 * /argp 即生效。缺省 'en' 保持既有测试与直接调用方的输出逐字节不变。
 */
export declare function renderArgpStatus(host: ArgpStatusHost, invocation: Pick<CommandInvocation, 'agent'>, locale?: UiLocale): CommandResult;
