import type { Session } from '@deepseek-ai/dsh-session';
import { type CompactionResult } from '@deepseek-ai/dsh-compaction';
import { VOCAB_NOTE_MARKER } from '../constants.ts';
import { type PruneTxHost } from '../prune-tx.ts';
import type { Atom } from '../argp-types.ts';
import { type RTagInput } from './factor-atoms.ts';
import { type ThinkHideTarget } from '../thinking-hide.ts';
import { FactorLedger, type RenderVocabularyResult } from './factor-ledger.ts';
import { type PrunePlan } from './retention-score.ts';
import type { FileSnapshot } from './types.ts';
export interface FactorEngineConfig {
    /** 焦点轮数（§2.5 默认 1，可 2 防摆荡）。2.0.0 零旋钮：ArgpEngine 传固化常量 getter；直接构造（测试/评测）可传值。 */
    focalTurns?: number | (() => number);
    /** 词表每类 topN（§1.4）。2.0.0 零旋钮：装配面传固化常量 getter；直接构造可传值。 */
    vocabTopN?: number | (() => number);
    /** sticky 闭集观察窗（轮）。 */
    stickyWindowTurns?: number;
    /** 词表渲染预算（字符）。 */
    vocabBudgetChars?: number;
    /**
     * 大原子原位瘦身层（clip-hygiene 落地案，in-place-slim.ts）。同 clip 纪律：
     * **内部裸项，严禁进 static Config schema**，env ARGP_FACTOR_SLIM 唯一触达通道
     * （resolveSlimMode）。两态（**缺省开**，2026-11-30 D 两面成对批定谳后翻档）：
     *  - 'arrived'（缺省）= 落地精简（pre-step 钩子对**新落盘**大 R 即落即桩：只碰 R、
     *    豁免召回副本/附件/克隆，冷 resume 不追改历史；时机归落地，双栖入账）；
     *  - 'off' = 关侧逃生口（`ARGP_FACTOR_SLIM=off|0`，EGRESS=0 同形态）——现世界
     *    字节不变，对照臂/应急回退通路。
     * 第三态 'retention'（随剪时机，=1）已退役（D 两面成对批裁定基座 arrived/off，
     * 该态从未进判据也未跑过批）；未识别值走缺省面 arrived（缺省安全随缺省侧翻转，
     * 见 resolveSlimMode 注）。
     */
    slimMode?: SlimMode;
    /**
     * 散文扫描带上限（design-prose-keyword-recall §1.1）。内部裸项，严禁进 static
     * Config（ZK1）：undefined=窗相对现算 defaultProseCapChars；测试/bench 直给小值
     * 触发截断路径；**0=search_history 散文带整体关闭**（评测对照臂，S6 裁定 config
     * 注入为唯一形、不开数值 env 第二形）。
     */
    proseScanCapChars?: number;
}
/**
 * P6-④ 触发收敛的评测逃生口（slim/pressure 同款纪律：禁入 static Config，env 是唯一通道）：
 * 缺省 = 估算驱动退役（只认手动 compact + context 报错两信号，估算永不触发破坏性改写）；
 * env 置 1 恢复旧 pre-step 估算驱动路径（压力剪 + 缺口摘要 + note 每 pre-step 刷新，
 * 旧世界字节级复现，供修前/修后对照臂）。非法值 ⇒ 缺省（退役生效，安全方向）。
 * 生效 = 构造期快照（档切换须重挂引擎，不做活读）。
 */
export declare function resolvePressureTriggerEnabled(env?: NodeJS.ProcessEnv): boolean;
/**
 * （C10 夹剪层 `ARGP_FACTOR_CLIP` + `resolveClipEnabled` 已于 2026-11-30 随臂退役：
 * 原位瘦身（slim，缺省开）在落地时机覆盖同一收益面；clipOrder/clipText 同批删净，
 * clip-shape.ts 只余 slim 复用的几何本体。git 历史可考。）
 */
/**
 * 瘦身层两态（2026-11-30 退役随剪态；同日 D 两面批定谳后**缺省开**）：
 *  - 'arrived'（缺省）：时机归落地——pre-step 对新落盘大 R 即落即桩（slimArrivals），
 *    发射形与双栖契约见 in-place-slim.ts。
 *  - 'off'：关侧逃生口（显式 `off`/`0`），字节不变。
 * 退役注记：原第三态 'retention'（组剪收尾追加瘦身事务）随 D 两面成对批后的
 * 面收敛退役——它从未进配对判据（§9 两面批 = arrived/off）也从未跑过批；
 * 判据基座只留「开/关」单变量。git 历史可考。
 */
export type SlimMode = 'off' | 'arrived';
/**
 * 大原子原位瘦身档（ZK1 纪律不变：禁入 static Config、env 唯一通道；2026-11-30
 * 翻缺省开批：评测逃生口 ⇒ 关侧逃生口）：`ARGP_FACTOR_SLIM=off|0` ⇒ off（对照臂
 * 与应急回退，字节不变），其余（含缺省/非法值/**已退役的 '1'**）⇒ arrived。
 * 「非法 ⇒ 缺省面」的方向随缺省侧翻转：缺省侧现在是 96 run 成对批验过的面
 * （质量双满、−64% 成本），误设值跟缺省走即跟已验面走。
 * 生效=构造快照（层切换=策略文档换版，须重挂引擎）。
 */
export declare function resolveSlimMode(env?: NodeJS.ProcessEnv): SlimMode;
/**
 * §D 影子反事实逃生口（同 clip 纪律：env 唯一通道，缺省关=字节不变）：
 * `ARGP_FACTOR_SHADOW=1` 打开；日志落到 `ARGP_FACTOR_SHADOW_LOG`（未设则只读不写）。
 * 只旁路重算并**记录**「把 sticky/focal/err 从硬保护降级为软评分」后的剪序差异，
 * 发射用的 plan 不受任何影响。
 */
export declare function resolveShadowEnabled(env?: NodeJS.ProcessEnv): boolean;
/**
 * §D 影子反事实的落盘路径（与 {@link resolveShadowEnabled} 同源同纪律；env 名不变）。
 * 未设/空串 ⇒ undefined（只走 `host.log`，不落文件）。此前消费点裸读 `process.env`，
 * 使 `describeWorld` 不再是 env 的唯一真相源；现收口到 resolver。
 */
export declare function resolveShadowLogPath(env?: NodeJS.ProcessEnv): string | undefined;
/**
 * §9.37 出口闸解析（每次 pre-step 调用，读实时设置——设置页改动免重挂生效）：
 *  - env ARGP_FACTOR_EGRESS=0 = 硬关（对照臂覆盖一切，压缩阈值设置也不开）；
 *  - 设置 compactionThreshold > 0 = 开，线 = 声明窗 × 比例（「压缩阈值」语义，
 *    2026-11-15 用户裁定：可开启并自行设置比例）；
 *  - env ARGP_FACTOR_EGRESS=1（无设置）= 开，线 = 占用率线（line = W_eff；
 *    2.3.3 占用率线裁定——旧公式线「窗 − 输出预算 − 2%」退役，评测/对照口径同步）；
 *  - 都没设：**接管世界（ARGP_FACTOR_DISPATCH 缺省=takeover）⇒ 开（占用率线）**；
 *    off/shadow 世界 ⇒ 关（撞墙 400 兜底，旧世界发射字节不变）。
 *    2026-11-25 翻转依据：宿主把 max_tokens 钳至 窗−估算prompt，钳制线（≈W−输出预算）
 *    低于 pressure 线（0.8W）——大固定面会话落入两线间死亡带时，缺省世界无任何压缩
 *    触发点，轮次被钳到 out=1 空转（台架 6 轮死复现；README 亦记录过真实端点同款
 *    「门关轮次空转」）。接管判据表三域+64K 实机与门关 6/44 vs 门开 44/44 对照背书后，
 *    旧保守裁定的前提不再成立。逃生口：ARGP_FACTOR_EGRESS=0 显式关。
 *    2.3.3 线形塌缩后：钳死区的 length 变体由钳制双闸门咬合接走，投影过 W_eff
 *    由本闸先剪——死亡带防线从单闸改为或门（账见 argp-engine egressGate docblock）。
 */
export interface EgressResolution {
    enabled: boolean;
    /** 非 null = 设置比例线（线 = 声明窗 × ratio）；null = 占用率线（线 = W_eff，2.3.3）。 */
    lineRatio: number | null;
}
export declare function resolveEgress(env?: NodeJS.ProcessEnv, compactionThreshold?: number): EgressResolution;
/** 复用 prune-tx 的窄宿主 + 文件快照探针（可再生性证明原料；缺 ⇒ 永不放行）。 */
export interface FactorEngineHost extends PruneTxHost {
    fileSnapshot?: (canonicalKey: string) => FileSnapshot | null;
}
export interface FactorDecision {
    plan: PrunePlan;
    /** 非 shadowed 的 R 候选（seq → 原料），供发射与遥测。 */
    candidates: Map<number, RTagInput>;
    tagsBySeq: Map<number, RTagInput>;
    latestTurn: number;
    focalSize: number;
    stickyActive: number;
    /** §2.3 降级链上报量（>0 时调用方必须可见，不静默）。 */
    shortfallChars: number;
    /** P6-③ 裁定 3：强制先行段（中断轮半截 A + 孤儿工具对；已含在 plan.pruneOrder 头部）。 */
    interruptedForcedSeqs: number[];
    /**
     * 焦点尾窗是否降级（2026-11-13 用户裁定）：最新轮 A/R 占比 ≥50% 且该轮
     * 协议组 >10 ⇒ 焦点从整轮收窄到最新 10 组。false = 现行整轮焦点（字节不变）。
     */
    focusEscalated: boolean;
    /** 降级后的焦点原子集（A 与其全部 callId R）；未降级时为空集。 */
    focusSeqs: ReadonlySet<number>;
    /** 焦点区内协议组总数（遥测：是否触发尾窗/宽度账）。 */
    focusGroupCount: number;
    /** 最新轮 A/R 字节占全部 A/R 字节的比例（遥测/触发线复核）。 */
    latestTurnShare: number;
    /**
     * A1 降级集（2.2.1 包二，仅非升级态）：位置带（超名额）∧ 事实门（全组 defined R
     * 均 superseded 判死）双过的组的全部 seq。发射端（planProtocolGroups）据此放宽
     * 位置/轮次门；事实门（missing/live R/附件/连续性）一律不放宽。空集 = 零行为变化。
     */
    demotedSeqs: ReadonlySet<number>;
    /** 事实门后实际降级组数（遥测；[argp-quota] 影子列）。 */
    demotedGroupCount: number;
    /** 降级带候选组数（仅位置门，事实门之前；遥测）。 */
    quotaBandGroups: number;
    /** δ·W_eff 收缩后实际生效的焦点名额（遥测；窗未知 = 固化 N）。 */
    quotaUsed: number;
}
/** 词表 note 的行首标记（单一事实源在 constants.ts；此处保留 re-export 供既有测试/调用方）。 */
export { VOCAB_NOTE_MARKER };
/**
 * arrived 态的会话指引文案（落地精简专属，调用方 = argp-engine 的 context provider）。
 *
 * 存在理由：落地瘦身让原子可能在**首次压缩发生之前**就被 stub——「指南随首次压缩
 * 事务诞生」的时机在 arrived 态失控（组剪可能很晚、甚至整场不发生）⇒ 指南诞生必须
 * 与压缩事件解耦，会话开局即在位。文案在目录快照刷新点之间**逐字恒定** ⇒ 前缀缓存
 * 零波动（被动目录 cadence 仍锁压缩事务，不随落地动——见 slimArrivals 注记）。
 *
 * 措辞三件各有所本：
 *  - 「the labels below」改写为目录无关形——快照未出时下方无目录，不能指空；
 *  - 快照语义披露：被动目录只随压缩刷新（router 底座已含活表出口与 search 范围
 *    诚实，本尾句只补 arrived 专属的**落地时机**，与底座零重复；§9 预注册）。插入点
 *    = ' Rules:' 约束块**之前**——约束块钉末位高权槽是裁定纪律，说明性尾句不得
 *    后挂稀释（快照文本无 ' Rules:' 引导时退回直贴尾部）；
 *  - 样式零新增：不引入引导文体之外的 `ns:value` 演示、不带逐桩值绑定
 *    （rel: 泄漏定罪红线——样式裸讲无罪，值绑定才是强度来源）。
 */
export declare function arrivedGuideText(snapshotText: string): string;
export interface ProtocolGroup {
    aSeq: number;
    rSeqs: number[];
    /** surface 序、连续切片；prune-tx 的 shadowedRange 必须与 replace 范围严格相等。 */
    seqs: number[];
    chars: number;
    atoms: Atom[];
}
export interface ProtocolGroupPlan {
    groups: ProtocolGroup[];
    /** 未被组吸收的 selected R（A 保留）→ 空 tool/result 克隆，配对不破。 */
    rOnly: number[];
}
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
/**
 * A+R 组剪选择（2026-11-13 用户裁定，design-group-prune）：
 *  - R 入选（或已是因子桩）且 A 的全部 callId 闭包成立 ⇒ A+R 整组驱逐；
 *  - 旧 A+桩组（K pack）即使 R 未入选也驱逐（死重 GC，回收 K 面 args）；
 *  - selected R 的 A 未被组吸收（附件/位置/连续性门跳过）⇒ rOnly；旧「空 tool 桩」
 *    形态已随 2026-11-26 存档毒裁定废止——发射端 issuer 在世 ⇒ held（计入真实缺口），
 *    离场 ⇒ 压缩检查点（见 decide 的 rOnly 环）；
 *  - 缺失 R 的 A（中断轮）只有在 forced（in selected）时才整组驱逐；
   *  - 焦点/open 保护：默认（focusSeqs=null）非 forced 组必须 turn < protectFromTurn
   *    且不在 open turn；焦点尾窗降级（focusSeqs≠null）时改按焦点原子集保护，焦点外
   *    组（含 open 轮内）可整组驱逐；
   *  - A1 降级集（2.2.1 包二，demotedSeqs，仅 focusSeqs=null 侧生效）：事实门已判死
   *    的组放宽位置/轮次两道**位置门**；missing/live R/附件/连续性**事实门一律不放宽**；
   *  - 组 seqs 必须是 surface 连续切片（防止 replace 区间吞掉夹在中间的节点）。
   */
export declare function planProtocolGroups(atoms: readonly Atom[], surfaceSeqs: readonly number[], selected: ReadonlySet<number>, opts: {
    protectFromTurn: number;
    openTurn: number | null;
    /** null = 未降级（turn/open 判据）；非 null = 焦点尾窗降级（只保护该集合）。 */
    focusSeqs: ReadonlySet<number> | null;
    stubSeqs: ReadonlySet<number>;
    attachmentSeqs: ReadonlySet<number>;
    /**
     * A1 降级集（2.2.1 包二）：decide 事实门（全组 R superseded 判死）放行的组 A seq
     * 及其 R。仅 focusSeqs=null（非升级态）时被消费：放宽本函数的 turn/位置两道保护门，
     * 其余事实门照常。null/缺省 = 零行为变化（旧调用方字节不变）。
     */
    demotedSeqs?: ReadonlySet<number> | null;
}): ProtocolGroupPlan;
/**
 * prose-keep 携散文尾行（2026-12-07 用户裁定）：组剪/forced-A 检查点在 base 之后
 * 追加 qualifying A（纯散文 ≥ {@link FACTOR_PROSE_KEEP_MIN_CHARS}）的原文——轮中
 * 混合消息的重要正文不再随组死亡；args 随 A 同死不进引文，超上限截断加省略号。
 * base 原样在**前**：全部前缀判据（swallowableX 标记回溯、resume 指针找回、
 * 桩游程同文归并）不受影响；引文不同的检查点天然不并条（同文判据）。
 */
export declare function appendProseKeep(base: string, prose: string | undefined): string;
export declare class FactorEngine {
    /**
     * 被剪账本**按会话分桶**：账本键是 rootSeq（会话内 seq），引擎却是宿主进程级单例。
     * 共享一份 = A 会话的 seq 被 B 会话的 recall_history 取到 B 的无关事件（静默串台），
     * 且 addPruned 的 rootSeq 去重会让第二个会话的同 seq 条目被丢弃。
     * `ledger` 兼容读 = 最近一次被 observe/decide/vocabulary 触达的桶（单会话测试/诊断）。
     */
    private readonly ledgers;
    private lastLedger;
    private states;
    private readonly host;
    private readonly cfg;
    constructor(host: FactorEngineHost, config?: FactorEngineConfig);
    /** 会话账本（懒建；见 ledgers 字段注释）。public：召回工具按执行会话取桶。 */
    /** 散文带 cap 覆盖（search_history 装配读；undefined ⇒ 装配层按窗相对现算）。 */
    proseScanCapOverride(): number | undefined;
    ledgerOf(session: Session): FactorLedger;
    /** 兼容读：最近一次被 observe/decide/vocabulary 触达的会话账本（诊断/单会话测试）。 */
    get ledger(): FactorLedger;
    /**
     * 召回入口账本（冷 resume 修复）：新进程里进程内账本是空的，而账本的唯一真相是
     * 日志（被剪 R 的 shadowed 投影 + 原事件仍在）。召回工具直接读账本 ⇒ 必须先在
     * 首召回时补一次 observe 重放；否则 resume 后 `list_labels` 谎报 0 条、
     * `recall_history` 永远 no match，直到下一次压缩事务才"突然恢复"。
     * 幂等：observe 的 rootSeq 去重保证重复重放不双计；每会话每进程至多补一次
     * （后续压缩事务已在线更新）。
     */
    ledgerForRecall(session: Session): FactorLedger;
    private stateOf;
    /**
     * 被遮蔽 seq 集合（A6）：走 recall.ts 的**增量账本**（游标只扫新追加事件），
     * 不再每次 `decide` 用 `scanShadowedSeqs` 全日志重扫。口径与 `scanShadowedSeqs`
     * 相同（只认 compaction/prune，error-end 丢弃声称，L9 双向锁）。
     */
    private shadowedSeqs;
    /**
     * 观察路（sticky 通道 + 被剪账本 + 在线文件快照）。幂等：ledger rootSeq 去重。
     */
    private observe;
    /** 纯决策（无发射副作用）：单测主对象。targetReleaseChars = 需释放的下界。 */
    decide(session: Session, targetReleaseChars: number, opts?: {
        windowEffTokens?: number;
    }): FactorDecision;
    /**
     * §D 影子反事实记录（只读）：在同一批候选上，把 sticky/focal/err 从硬保护降级为
     * 软排序后重算一次 planPrune，把「多释放了哪些枚、各因哪个降级位、cur vs shadow 的
     * released/shortfall」写进日志。发射用的 plan 完全不受影响——本方法不返回、不改状态。
     */
    private logShadowCounterfactual;
    /**
     * 压力剪一笔：决策 → 协议组（A+R 整组 + K pack）/ R-only 空桩 → prune-tx 成对发射。
     * 目标不达不放宽；组剪收益按区间实际 chars 复核。
     *
     * **2.2.2 根修（2026-11-26 session-43df801e 存档加载失败案）：本引擎不再发射任何
     * 非 append 的 tool/result。** 旧 C10 夹剪臂以「R-only tool/result replace 改写
     * inner text 保 callId 配对」发射，宿主 v4 fold 对该形态执行 requireTurn()，而压缩
     * 事务可落在轮间隙（手动 /compact 走宿主 idle maintenance，实证
     * compaction/start.data.turn === null）⇒ 无合法表达、写入侧不拦、下次加载整档
     * corrupt 拒载。根修当年把夹剪从「改写 R 节点」挪到「组剪检查点文本变体」；
     * C10 臂本体已于 2026-11-30 退役（原位瘦身缺省开覆盖同一信息轴），本引擎组剪
     * 检查点自此只有 交互/中性 两态文本；本段保留作教训锚——requireTurn 纪律由
     * slim 的开轮门控（detectOpenTurn 拒发）现役执行。
     */
    compactIfNeeded(session: Session, targetReleaseChars: number, opts?: {
        windowEffTokens?: number;
        reportShare?: {
            toolShare: number;
        };
    }): CompactionResult | null;
    /**
     * 落地精简（arrived 态；调用方 = argp-engine pre-step，钩位 = bindSession/
     * skipPresets 之后的破坏性路径侧）。契约全文见 in-place-slim.ts 文件头，
     * 时机语义单态（随剪对照案已退役）：
     *  - 候选 = 游标之后**新 append** 的 tool/result ∧ 事件自身在面（replace 克隆
     *    root≠自身排除）∧ ∉shadowed ∧ ∉已瘦 ∧ 无附件 ∧ 非召回工具副本（isRecallTool
     *    = 与 decide 事实收集层同族的反递归闸）∧ 文本达瘦身阈；每批 ≤8 枚旧者先；
     *  - 冷 resume 不追改历史：首见把游标定到日志尾即返——历史大原子属组剪
     *    决策面，落地语义只覆盖引擎活体期间新落的原子（确定性 + 臂纯度）；
     *  - 开轮豁免**不存在**（设计语义恒然）：落地即现场，
     *    「刚要大结果」也照桩——双栖与指南承担找回；但开轮门控保留（轮间隙/畸形轮
     *    无合法表达，session-43df801e 纪律）；
     *  - 改写发生在**面尾** ⇒ 前缀缓存零撕裂（该处尚无缓存）、delta 记账连续；锚点
     *    仍走共享发射段全量重估（重保守冗余）；
     *  - **绝不刷新 systemPrompt.context 目录快照**：目录 cadence 锁压缩事务——目录
     *    churn = 系统头部全前缀未命中价重灌，比落地省的账贵一两个量级。双栖入账
     *    （addPruned）即时生效 ⇒ list_labels 活表 / search_history 字面带 /
     *    recall_history(自派生标签) 三级阶梯立即可用；
     *  - 异常自闭环：emitSlimTx 内 try/catch + 事务 error-end，外层 pre-step 再兜
     *    一层，不阻断本步。
     */
    slimArrivals(session: Session): void;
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
     *  - 候选只认工作集族（召回族两侧都不进——落地侧已排除，墙侧同闸）∧ 面存活 ∧
     *    ∉shadowed ∧ ∉已瘦 ∧ 克隆 root=自身 ∧ 无附件 ∧ 文本达瘦身阈；
     *  - 发射形与 arrived 完全同源（emitSlimTx 单事务形），只换日志案别（'wall'）。
     */
    slimWall(session: Session): void;
    /**
     * 瘦身发射段（slim 层**唯一**事务形）：start → summary（全跨度 claim）→ 逐枚
     * prune + 单节点 replace（头尾桩克隆 tool/result，callId 逐字）→ end → 双栖入账
     * （addPruned + slimmedSeqs）→ 锚点全量重估。span 守卫/配对护栏/error-end 兜底
     * 逐字共用；日志前缀由时机案别给出（`[argp-slim/arrived]` / `[argp-slim/wall]`），
     * 模式字样不得进任何模型可见面。
     */
    private emitSlimTx;
    /**
     * 事件触发隐思考·计划面（2026-12-07 批；发射与投影见 src/thinking-hide.ts，
     * 触发接线在 ArgpEngine——本方法是纯计划，供锁直测）。
     *
     * 裁决（用户 2026-12-07 定稿）：
     *  - **跨轮**在面 assistant（含 reasoning 块者）⇒ `del`（零仿写面）；`stubMode`
     *    （400 签名翻档后）⇒ `stub`；
     *  - **开轮焦点槽**内 ⇒ 逐字保留（工作台）。槽=复用 planFocusTail 的裁决形：
     *    升级态=最新 FOCUS_GROUP_CAP 组（focusSeqs 并入）；非升级态=开区按位置的
     *    最新 quotaUsed 组（名额=min(20, ⌊0.3·W_eff·cpt÷组均字符⌋)，窗未知回退 20）；
     *  - **开轮出槽**（含无组的裸 A）⇒ `stub`（红线：开轮永不删块，wire 义务实锤）；
     *  - 覆盖账从日志里既有 `plugin:argp/thinking-hide` marker 按序重建（del/stub 幂等跳过；
     *    `stubMode` 翻档 ⇒ 历史 del 覆盖者重新点名补桩，stub 为终形不再回翻）；
     *  - 畸形日志（openTurn=-1 号读不出）⇒ 空计划拒发（宁缺勿错，prune-tx 同纪律）。
     */
    planThinkingHide(session: Session, opts: {
        windowEffTokens?: number;
        stubMode?: boolean;
    }): {
        targets: ThinkHideTarget[];
        stats: {
            del: number;
            stub: number;
            slot: number;
            skipped: number;
            openTurn: number | null;
        };
    };
    /**
     * 表面桩游程随剪回收（2026-11-26 审计：桩 kind=compact-checkpoint ⇒ atomize 判 X，
     * 永不进 A+R 剪枝面；prose 三桶带按 own-kind 排除 ⇒ 双盲不可回收；§11.8 归并通道
     * 随图臂退役 ⇒ 跨事务累积泄漏 + 同文连排破坏角色交替）。
     * 事务内的相邻同文并条（prune-tx 归并 pass）已阻断新游程生成；本方法处理**跨事务
     * 累积与存量会话**：扫当前表面极大同文 checkpoint 桩游程（≥FACTOR_STUB_RUN_MIN），
     * 发一笔 tombstone-merge 事务每条并一。纪律：判据认 kind+逐字节同文，不认文案子串
     * （避开图臂 '[elided ' 文案漂移坑）；同文 ⇒ 归并零信息损失（交互桩文本含各自
     * keys，异文自然不并，指针语义保留）。**绝不独立发维护事务**——只在 compactIfNeeded
     * 已有事务落地（surface 已换代、换代税已交）后随剪执行；异常只记日志不影响主事务。
     * 倒挂机理（§8-12）：游程按**面投影位置序**采集——早先事务剪靠后区段（墓碑 seq 小、
     * 落位靠后），晚些事务剪靠前区段（墓碑 seq 大、落位靠前）⇒ 游程首尾数值倒挂，发出的
     * shadowedRange `start > end` 是宿主契约内的面位置端点形态（claim↔replace 同形同倒，
     * 回归锁 surface-fold-legality）；**勿排序**，排序与 replace 折叠几何不相容。
     */
    private reclaimStubRuns;
    /**
     * §B-2a 结构去重驱逐（0-LLM）：宿主**每次压缩后**把再注入三件套
     * （agent-instructions/runtime-context/skill-catalog）重新注入一份——档案实锤
     * 2026-11-25（prose 域 catalog ×4 = 首注 + 3 次压缩）。旧副本与新副本内容同源，
     * 驱逐无需摘要、无需入账（U 无召回标签）。每 kind 保留 surface 最新一枚，旧者
     * 整节点离场（中性检查点墓碑）。时机：重复只在**下一笔事务前**存在（重注入发生
     * 在压缩事务之后），本方法在接管事务的开头回收。
     */
    dedupeReinjected(session: Session): CompactionResult | null;
    /**
     * 组剪检查点文本（2.2.2 根修后 C10 夹剪层的唯一合法落点）：把一个整组区间压缩成
     * **单条 user/message 检查点**（user replace 不受轮/步约束，压缩事务可安全落在轮间隙），
     * 文本两态由组内成员决定（C10 夹剪文本态随臂退役 2026-11-30，其教训由原位瘦身的
     * 开轮门控继承——见本类头注与 clip-shape.ts 头注）：
     *  - 交互组 ⇒ 专段带 tool: 即时指针（P7 带 + ZT7/ZT10）；
     *  - 其余 ⇒ 零指针中性标记。
     */
    private groupCheckpointText;
    /** 词表段（渲染出口；注入通路见 refreshVocabularyNote）。 */
    vocabulary(session: Session): RenderVocabularyResult;
    /**
     * 系统级动态目录快照（2.2.3；systemPrompt.context 的单一数据源）。
     *
     * 与 `refreshVocabularyNote` 的区别：note 是**事务流**里的历史通知，可能因
     * steer/替换/吞并而不可见；快照是**宿主每次装配请求时**读取的模型侧上下文，
     * 只在压缩事务成功收尾时更新。调用方必须把返回对象的 `text` 冻结到会话状态，
     * 不得让 provider 每次请求重新从 live ledger 渲染——否则“目录变化”会脱离
     * “压缩事务”这个唯一的缓存断点时机。
     */
    vocabularySnapshot(session: Session): {
        text: string;
        epoch: number;
    };
    /**
     * 词表 note 的单一可见副本维护（§1.4 注入位定稿：**不进 system 前缀**——每轮变动
     * = 跨轮前缀缓存全断，`6d252cf` 教训；note 常驻剪枝区带、内容随 epoch 重写）。
     * 2.2.3 起有 `systemPrompt.context` 时由 `ArgpEngine` 停用本路径（context 快照
     * 承担目录）；本方法仅作为无该服务时的降级通道保留。
     *
     * 通路 = pre-step 的 steer/replace（auto-continue 同款 notice 先例）：
     *  - 首注：steer 一条 notice（source.kind='argp'，宿主归 X：进请求、不参剪、UI 按
     *    notice 渲染）；指针以标记回溯为准——steer throw 或未落盘都**不记指针**
     *    （记了 resume 找不回，等于坏指针 ⇒ 下轮自然重试）。
     *  - 更新：**单节点 replace 原地重写**（墓碑归并同形态；replace 副本 model-only，
     *    UI 留首份 notice——词表本就常驻更新，旧副本进 UI 无害）。绝不再 steer 第二条
     *    （X 在 factor 臂永不参剪，多副本 = 不可剪地板累积）。
     *  - resume：进程重启后指针丢失，按 VOCAB_NOTE_MARKER 从日志尾回溯找回最新副本。
     */
    refreshVocabularyNote(session: Session, steer: (text: string) => unknown): Promise<void>;
}
