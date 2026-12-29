import type { Session } from '@deepseek-ai/dsh-session';
import { type CompactionResult } from '@deepseek-ai/dsh-compaction';
import type { SeqSet } from '../seq-bitset.ts';
import { VOCAB_NOTE_MARKER } from '../constants.ts';
import { type PruneTxHost } from '../prune-tx.ts';
import type { Atom } from '../argp-types.ts';
import { type RTagInput } from './factor-atoms.ts';
import type { ImagePathResolver } from './image-projection.ts';
import { FactorLedger, type RenderVocabularyResult } from './factor-ledger.ts';
import { type PrunePlan } from './retention-score.ts';
import { planFocusTail, type FocusTailPlan } from './focus-tail.ts';
import { type SlimArrivedHost } from './slim-arrived.ts';
import { type SlimWallFresh, type SlimWallHost } from './slim-wall.ts';
import { type PlanThinkingHideHost } from './plan-thinking-hide.ts';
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
 *  - env ARGP_FACTOR_EGRESS=occupancy（无设置）= 占用率线（line = W_eff；
 *    2.3.3 裁定，现降级为显式对照档——仅用于已知截断可恢复的宿主）；
 *  - env ARGP_FACTOR_EGRESS=1（无设置）与都没设：**开（可兑现线）**——
 *    line = W_eff − maxTokens − ε，镜像宿主服务端钳位谓词 `prompt + maxTokens > W`
 *    （2.8.0 改判：12-29 36 分钟实跑证伪 2.3.3「截断可恢复」前提——
 *    服务端静默钳 max_tokens→W−prompt，turn/end max-tokens 令 headless 同秒 rc=1，
 *    clamp 闩与 400 网都等不到下一帧；唯一不留赌局的杠杆是别发出兑现不了的预算承诺）。
 *
 * 历史：2026-11-25 翻转「缺省关→开」的依据（钳制线低于 pressure 线的贴线饿死带、
 * 台架 6 轮死复现与 64K 实机对照）依旧成立；2.3.3 把输出预算项从线里整个扔掉
 * 则被 2.8.0 实锤推翻——「占用率线」只回答"提示词装不装得下"，不回答
 * "装下之后还剩不剩得下一条应答"。逃生口：ARGP_FACTOR_EGRESS=0，
 * 对照占用率线：ARGP_FACTOR_EGRESS=occupancy。
 */
export type EgressLineMode = 'deliverable' | 'occupancy' | 'ratio';
export interface EgressResolution {
    enabled: boolean;
    /** 非 null = 设置比例线（线 = 声明窗 × ratio）；null = 可兑现线或占用率线。 */
    lineRatio: number | null;
    /** lineRatio===null 时的线形判别（deliverable 缺省 / occupancy 显式对照档）。 */
    lineMode: EgressLineMode;
}
export declare function resolveEgress(env?: NodeJS.ProcessEnv, compactionThreshold?: number): EgressResolution;
/**
 * 可兑现线纯函数：镜像宿主钳位谓词 `prompt_actual + maxTokens > W`，
 * 线 = W_eff − maxTokens − ε。ε = min(max(20%·W_eff, 512), max(512, 1%·W_eff × boost))
 * ——下限 512（小窗至少容一枚工具调用），上限取 20%·W_eff 与 512 的较大者，
 * 避免在 1K 级小窗上把下限反削掉。2.8.0 缺省线，不读宿主私有
 * fitOutputCap 的 32K/¼ 常数——那是替宿主 chars/4 烂估算买的保险，
 * ARGP 的 usage 锚定投影不需要重复买。
 * @returns ≤0 = 输出预算吃满窗，任何压缩都无法兑现承诺 ⇒ 关闸交 400 网并 warn。
 */
export declare function deliverabilityLine(windowEff: number, maxTokens: number, marginBoost?: number): number;
/** 复用 prune-tx 的窄宿主 + 文件快照探针（可再生性证明原料；缺 ⇒ 永不放行）。 */
export interface FactorEngineHost extends PruneTxHost {
    fileSnapshot?: (canonicalKey: string) => FileSnapshot | null;
    /** 图剪路径 resolver 装配位（image-prune c4：ArgpEngine.ctx 官方同款接线；
     *  缺席=全 undefined ⇒ 无路径兜底桩，绝不编路径）。 */
    imageAttachmentAccess?: () => ImagePathResolver | null;
}
export interface FactorDecision {
    plan: PrunePlan;
    /** 非 shadowed 的 R 候选（面 seq → 原料），供发射与遥测。 */
    candidates: Map<number, RTagInput>;
    /** 根键账本图（日志真相）：发射段折根入账的 tags/preview 唯一源（ZT6）。 */
    ledgerTagsBySeq: Map<number, RTagInput>;
    /** 面键事实视图（行关=ledgerTagsBySeq 恒等别名）：检查点工具名/rOnly/在线折根
     *  输入等面 seq 消费位的数据源（image-prune §2-C2 逐键位消费表）。 */
    surfaceTagsBySeq: Map<number, RTagInput>;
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
interface SessionFactorState {
    /** 已观察到的日志尾 seq；-1 = 尚未首观察（首观察批 = 重放批，不采快照）。 */
    observedUpToSeq: number;
    /** 本进程内已原位瘦身的原 R seq（同事务/后续事务的重复瘦身排除；有界=仅瘦身过的
     *  枚）。冷 resume 缺此集合亦无碍：桩是 replace 克隆（root≠自身）经 stubSeqs 结构
     *  判据排除、原 seq 已不在面上不可能再入候选，最坏情形 slimResultText 对桩形判
     *  null 兜底——三重防线，无行为差。 */
    slimmedSeqs: Set<number>;
    /** arrived 态的落地游标（新落盘大 R 的扫描下界）。-1 = 本会话尚未首见 ⇒ 首次
     *  钩子把游标定到日志尾并跳过（**冷 resume 不追改历史**：历史大原子属组剪/
     *  retention 决策面，落地语义只覆盖引擎活体期间新落的原子）。 */
    arrivedUpToSeq: number;
    /** 召回前是否已做过一次日志重放（冷 resume 首召回必须补账，见 ledgerForRecall）。 */
    ledgerReady: boolean;
    /** 在线采到的事件时文件基线（seq → key → 快照）。 */
    snapshots: Map<number, Map<string, FileSnapshot>>;
    /** 词表 note 的当前 surface 节点 seq；null = 本会话尚未注入。 */
    vocabNoteSeq: number | null;
    /** 上次注入/重建时的账本 epoch（变化即重写 note）。 */
    vocabEpoch: number;
}
/** 词表 note 的行首标记（单一事实源在 constants.ts；此处保留 re-export 供既有测试/调用方）。 */
export { VOCAB_NOTE_MARKER };
/**
 * 图剪行挂载态指南句（image-prune 设计稿 v5 §4/§6「挂载态 +1 句」；c4c）——
 * **四层找回机制 + 纯文本出路**（出路段在此行、桩体不背，桩只带三要素）：
 *  ①桩原位自报只读路径 → `read_image(file_path=...)` 直读；②`attachment:image`
 *  结构标签走 list_labels/recall_history（键形与词表逐字一致，c1 发生侧）；
 *  ③search_history grep 桩录原文名（c3 投影面文件名可搜）；④盘上内容寻址对象
 *  永不删——剪枝只动面不动盘。
 * 纯文本出路：read_image 按 image modality 路由门控 ⇒ 无图模态模型没有这把工具，
 *  诚实出路只剩转抄桩路径给人 + 禁重跑生成调用 + 禁编未见图内容（issue #11 同谱）。
 * 插入点=arrived 尾句同规则：' Rules:' 约束块**前**（末位高权槽裁定纪律），
 * 无 ' Rules:' 引导时退回直贴尾部。**行关态恒等**（臂 boot 期静态 ⇒ 挂载态会话内
 * 不变 ⇒ 快照刷新点间字节恒定，前缀缓存零扰动）。三装配位（note 降级通道 /
 * arrived 底 / 目录快照）只走本单点。
 */
export declare const IMAGE_GUIDE_SENTENCE = " Images pruned by dsh-argp are replaced in place by a stub line carrying a read-only path to the file. Four ways back: open that path with read_image(file_path=...), recall the original via the attachment:image label (list_labels / recall_history), grep the recorded file name with search_history, or trust the disk \u2014 pruning never deletes the file. Without image modality you cannot view images: quote the stub path to the user instead; never rerun the producing call and never describe image content you have not seen.";
export declare function withImageGuide(guideText: string): string;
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
/** B2-4 四通道批：本尊迁出 `focus-tail.ts`（decide 焦点降级臂经 import 直消费）；re-export 承接对外面（测试 import 路径锁面零改动，循 VOCAB_NOTE_MARKER 先例）。 */
export { planFocusTail, type FocusTailPlan };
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
export declare class FactorEngine implements SlimArrivedHost, SlimWallHost, PlanThinkingHideHost {
    /**
     * 被剪账本**按会话分桶**：账本键是 rootSeq（会话内 seq），引擎却是宿主进程级单例。
     * 共享一份 = A 会话的 seq 被 B 会话的 recall_history 取到 B 的无关事件（静默串台），
     * 且 addPruned 的 rootSeq 去重会让第二个会话的同 seq 条目被丢弃。
     * `ledger` 兼容读 = 最近一次被 observe/decide/vocabulary 触达的桶（单会话测试/诊断）。
     */
    private readonly ledgers;
    private lastLedger;
    private states;
    readonly host: FactorEngineHost;
    readonly cfg: {
        focalTurns: () => number;
        vocabTopN: () => number;
        stickyWindowTurns: number;
        vocabBudgetChars: number;
        slimMode: SlimMode;
        proseScanCapChars: number | undefined;
    };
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
    stateOf(session: Session): SessionFactorState;
    /**
     * 被遮蔽 seq 集合（A6）：走 recall.ts 的**增量账本**（游标只扫新追加事件），
     * 不再每次 `decide` 用 `scanShadowedSeqs` 全日志重扫。口径与 `scanShadowedSeqs`
     * 相同（只认 compaction/prune，error-end 丢弃声称，L9 双向锁）。
     */
    shadowedSeqs(session: Session): SeqSet;
    /**
     * 观察路（sticky 通道 + 被剪账本 + 在线文件快照）。幂等：ledger rootSeq 去重。
     *
     * **双 map**（image-prune 设计稿 §2-C2，五轮 P2-⑤ 定名）：
     *  - `ledgerTagsBySeq`：根键 = tagRsFromLog 原样输出，喂账本与快照（日志真相）；
     *  - `surfaceTagsBySeq`：**面键**候选面视图——键=面 atom.seq；
     *    `tags/tool/callId/turn/preview` 恒日志面（标签键集=召回地址，剪图不改地址），
     *    `resultText/hasAttachment/sizeChars` 随面（节点自身 data；hasAttachment 与
     *    发射段 :867 消费同一 hasAttachmentBlocks 定义，单源禁二定义）；值=浅拷贝
     *    `{...rootTags, sizeChars: 面长度}`——RTags 对象两 map 共享引用，原地改=污染
     *    账本（五轮 P0-② 纪律）。**视图域=候选面域**：排除 shadowed 节点与
     *    「root≠self ∧ root∈shadowed」占位符克隆（与发射段 stubSeqs 判据同形——
     *    锁②「视图不复活 shadowed 原子」：占位符喂事实=已释放文本二次计价 +
     *    检查点交互工具名/降级带 superseded 判定的行位漂移）。
     *    **行关态=恒等别名 ledgerTagsBySeq**（臂 `image-prune-arm`）：宿主 pruner
     *    切片克隆（root∉shadowed）无条件入视图会让混合引擎余面今日就漂移——行
     *    关一切照旧是字节红线。
     *
     * 账本冷重放入账 = **纯折根并集**（image-prune v5／五轮 P0-①，不受臂约束=恒等
     * 修复）：shadowed 的每个面节点折根链入集。现行各剪枝形 shadowed 恒含根 ⇒
     * 与旧判据 `shadowed.has(seq)` 逐形一致；新增恰仅「剪枝克隆的根」形（图剪+组剪
     * 形③）——在线折根路（:987→:993）从不看存活克隆，冷重放自此与在线同路（ZT6）。
     * 四形检验与 slim 混合夹具锁见 design §2-C2 与 factor-v4-reload.test.ts。
     */
    observe(session: Session): {
        atoms: Atom[];
        ledgerTagsBySeq: Map<number, RTagInput>;
        surfaceTagsBySeq: Map<number, RTagInput>;
        cwd: string | undefined;
    };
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
     * 图剪薄方法（image-prune v5 §3/§9，c4 批；形制循 slim 通道薄方法）：焦点线
     * turn 制同源复算（protectFromTurn 与 decide 同式），窄宿主直传计划本尊
     * `image-prune.ts`。公共面=裁判锁直调位（组剪解耦测闸①②③④）。
     * 窗未知（手动 /compact 无 opts.windowEffTokens）⇒ 闸③无基数，保守跳过本步。
     */
    imagePruneStep(session: Session, windowEffTokens: number | undefined): void;
    /** B2-4 四通道批：通道本尊迁出 `slim-arrived.ts` `slimArrivalsPlan`（契约与时机语义见其头注）；薄方法 = 窄宿主直传（裁判锁全经公共方法）。 */
    slimArrivals(session: Session): void;
    /** B2-4 四通道批：通道本尊迁出 `slim-wall.ts` `slimWallPlan`（契约见其头注）；薄方法 = 窄宿主直传。
     *  fresh 缺省时墙以 openTurn 自推保护线（直调面）；compactIfNeeded 两臂透传 decide 同源保护线。 */
    slimWall(session: Session, fresh?: SlimWallFresh): void;
    /** B2-4 四通道批：计划本尊迁出 `plan-thinking-hide.ts` `planThinkingHidePlan`（契约见其头注）；薄方法 = 窄宿主直传。 */
    planThinkingHide(session: Session, opts: {
        windowEffTokens?: number;
        stubMode?: boolean;
    }): {
        targets: import("../thinking-hide.ts").ThinkHideTarget[];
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
