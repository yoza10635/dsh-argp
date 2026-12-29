/**
 * 跨引擎共享的默认阈值/预算/比例/超时（P4.2 工程卫生：单一来源）。
 *
 * 规则：跨引擎共享的默认值一律走这里的具名常量，禁止各引擎裸字面重复。
 * 各引擎 config 仍可覆盖（`config.x ?? DEFAULT_X`），本文件只承载"默认值"语义。
 */

/** 默认上下文窗口（token）。graph 引擎 windowTokens 缺省锚。 */
export const DEFAULT_WINDOW_TOKENS = 16_384

/** 默认保留目标（token）。graph 引擎 retainTokens 缺省锚。 */
export const DEFAULT_RETAIN_TOKENS = 8_192

/** chars/token 估算系数（无 tokenMeter 时的降级度量基准；非 CJK 桶，Issue5 后口径）。 */
export const DEFAULT_CHARS_PER_TOKEN = 3.5

/**
 * CJK chars/token 估算系数（Issue5，2.1.0）：`estTokens = nonCjk/3.5 + cjk/κ` 的 CJK 分量。
 *
 * **κ = 1.7 = Qwen3.8 tokenizer 标定值**（2026-11-17，tb21p 同帧配对差分：自然中文
 * 散文 30K chars 两独立组读数 1.714/1.675，pooled 1.70；读数表 design-2.1.0-batch §5）。
 * 3.5 对中文重负载系统性低估 ~2×（本常量的动机，外评 Issue5）。
 *
 * 跨 tokenizer 不重标定 = **刻意简化**（README 口径声明）：换端点时 κ 不自动跟随，
 * 估算仍只是兜底语义（anchored 真值面不受影响）。白名单判定与消费点见 `cjk.ts`。
 */
export const CJK_CHARS_PER_TOKEN = 1.7

/**
 * 宿主 token-meter 的 `CHARS_PER_TOKEN`（`dsh-token-meter/lib/types/estimate.js`，当前 = 4）。
 *
 * **仅用于 `shadowedTokenCount` 字段**（宿主契约：shadow-price fold 按此口径算净释放）。
 * 宿主**不导出**该常量（`index.js` 只 export `TokenMeter`），故插件侧以常量对齐。
 *
 * ⚠️ **手动同步责任**：宿主升级时须核对宿主 `estimate.js` 的 `CHARS_PER_TOKEN` 仍等于本值
 * （当前对 `0.1.7-alpha.2` 验证）。漂移的后果是宿主 running total / WebUI 显示每笔剪枝
 * 系统性偏移（账目一致性，非协议违约——invariant 只查非负整数）。
 *
 * 与 `DEFAULT_CHARS_PER_TOKEN`（3.5，引擎**内部**预算旋钮：window/retain 阈值、sortKey、
 * recall 预算）是两回事——后者是插件自己的估算，无需对齐宿主，用户仍可经 WebUI 调整。
 */
export const HOST_CHARS_PER_TOKEN = 4

/**
 * `shadowedTokenCount` 的**唯一定价点**（宿主契约字段）。
 *
 * 全部发射点（peratom flush 的整窗 summary / per-atom prune、prune-tx 的 summary /
 * 逐区间 prune）一律经本函数，禁止各点裸写 `/ 3.5` 或 `/ host.charsPerToken`——
 * 旧的病灶正是三处发射器三种口径（/3.5 硬编码、/4、旋钮 3.5）在同一条 fold 流上
 * 记两本账。口径锁定测试（`test/compaction-prune-017.test.ts`）对本函数与真实发射路径
 * 双重验锁：摘掉任一发射点的本函数调用必须变红。
 */
export function shadowedTokensOf(chars: number): number {
  return Math.ceil(chars / HOST_CHARS_PER_TOKEN)
}

/** 触发线占上下文比例（windowTokens 未显式指定时按 contextWindow × 此比例解析）。 */
export const DEFAULT_WINDOW_RATIO = 0.8

/** 保留目标占触发线比例（retainTokens 未显式指定时按 windowTokens × 此比例解析）。 */
export const DEFAULT_RETAIN_RATIO = 0.2

/** 焦点轮数缺省（2.0.0 起零旋钮：原 focalTurns 设置项退役，缺省固化）。 */
export const DEFAULT_FOCAL_TURNS = 1

/** 词表 note 每类行数缺省（原 vocabTopN 设置项退役，缺省固化）。 */
export const DEFAULT_VOCAB_TOP_N = 10

/** recall_history 缺省条数（原 recallLimit 设置项退役；沿用 P2-1 已测口径 5）。 */
export const DEFAULT_RECALL_LIMIT = 5

/** LLM 调用超时（ms）。peratom compressor/declarer timeoutMs 缺省锚（P4.3 统一）。 */
export const DEFAULT_LLM_TIMEOUT_MS = 180_000

/**
 * 逐原子压缩（Stage-1）**跳过**的上下文形态清单（v1.6.1）。
 *
 * 键 = dsh-llm 的 `ContextForm`（`MessageSource.form`，`message.d.ts:42-54`）：
 *  - `'relay'` = 另一个 agent 发给本 agent 的消息（子代理 `send_message` 的主动汇报）；
 *  - `'notice'` = 一次性事件记载（子代理结算通知 `subagent-settled` 等）。
 *
 * 跳过理由（2026-09-23 实战语料实证，session-53e3e89f）：
 *  这两类是**已经浓缩过一次的产物**——子代理把 46K–75K 字符的工作过程提炼成
 *  3.6–7.1K 字符的报告（10–20×）。实测行重复率 **0%**（无内部冗余可丢）、
 *  承重 token 密度 0.1–1.5%（散文式报告而非结构化数据），逐原子压缩只会造成
 *  二次损失。它们更适合交给剪枝事务：全留或全删 + 墓碑 + 标签取回
 *  可召回，而不是中间态的有损摘要。
 *
 * 注意两条正交轴别混用：`source.kind` 非 `'user'` 是「谁生产的」（注入 → 排除），
 * `form` 是「这是什么性质的东西」（本门控只按性质排除）。非-user-kind 的消息
 * 已被上一道判据排除，故本门控实际只作用于 dsh-agent 的 merge 扩展
 * （`agent-message` / `subagent-settled`）——它们仍是 user-role（`kind==='user'`），
 * 过 kind 门，原本会被放行。
 *
 * 传空数组 = 关闭本门控，退回 v1.6.0 行为（这些消息照旧进候选）。
 */
export const DEFAULT_SKIP_CONTEXT_FORMS: readonly string[] = ['relay', 'notice']

// FOCAL_DOC_HARD_WIDTH_RATIO（tiered 焦点文档 hard 宽度熔断阈值，§2.5 v1.1 +
// spike54 宽度账 8.3% 实测）已随 T-3 焦点分级臂退役 2026-11-30。

/** 词表 note 的行首标记：resume 找回 note 指针的判据；也是 prose 可吞判据
 *  （2026-11-13 审查 P0-6：note 不得成为散文 span 的永久 barrier）。改文案不得动标记。 */
export const VOCAB_NOTE_MARKER = '[argp-factor 词表]'

/** 因子组剪的压缩检查点文案（2026-11-13 用户裁定：空 developer 在宿主 compaction
 *  边界非法——fold 要求 open step；改用宿主原生的 compact-checkpoint user message）。
 *  模型可见，但只是"旧次要原子已压缩"的中性标记，不含指针；标签见词表 note。 */
export const FACTOR_COMPACTED_MARKER = '已压缩剪枝次要原子'

/**
 * 表面桩游程回收阈值（2026-11-26 session-43df801e 审计）：surface 上紧邻的
 * compact-checkpoint 桩（文本逐字节相同）达到该数即随**当笔压缩事务**顺带归并
 * （不独立发维护事务——surface 换代税只交一次）。阈=2 与事务内相邻同文并条
 * （prune-tx 归并 pass）对称同判据：相邻同文桩对模型本已不可分辨。1.x 图臂的
 * tombstoneMergeMinRun=8 旋钮已随 2.0 零旋钮退役（RETIRED_GRAPH_KEYS），不复活
 * 配置面。
 */
export const FACTOR_STUB_RUN_MIN = 2

/**
 * prose-keep 资格线（2026-12-07 用户裁定）：A 原子纯散文（`Atom.proseText`，不含
 * tool-call args）≥ 该值 ⇒ 组剪/forced-A 检查点携其原文尾行——轮中混合消息
 * （text+tool-call）的重要正文随组死亡是实测痛点（161 会话语料：378 条 qualifying，
 * 组剪候选的 64% 已被现机制吃掉）。阈值在真实语料上定谳。
 */
export const FACTOR_PROSE_KEEP_MIN_CHARS = 150

/**
 * prose-keep 引文上限：检查点内散文引文超长截断加省略号（检查点是常驻面文本，
 * 尾部长文不值驻留成本）。语料分位 p50=211 / p90=471 / p99=1797 / max=4036，
 * 2000 覆盖 99.2%（378 条中截 3）。
 */
export const FACTOR_PROSE_KEEP_QUOTE_MAX = 2000

/**
 * 焦点尾窗组数上限（2026-11-13 用户裁定）：最新轮 A/R 字节占当前 A/R 面
 * ≥ {@link FOCUS_TURN_SHARE_THRESHOLD} 时，焦点从"整轮"降级为该轮最新的
 * 至多 10 个 A+R 协议组——最后一轮本身过大时，整轮保护会让可剪面归零。
 * 只影响硬保护/组剪的焦点判据；散文浓缩仍按 turn 保护（不在此列）。
 */
export const FOCUS_GROUP_CAP = 10

/**
 * sticky 轨道上限（A5，长会话内存有界化）：每个 `file|errorcode` 组合一条轨道，
 * 超限时优先淘汰**已闭集**（不再提供保护）的、其次 lastFailTurn 最旧的一条。
 * sticky 本来就是观察窗语义（`stickyWindowTurns` 内才有效），丢掉最旧闭集轨道
 * 不改变仍在窗内的保护；不设上限时，遍历过大量失败文件的长会话会让该 Map 随
 * 「不同文件数 × 错误码数」增长。
 */
export const DEFAULT_STICKY_TRACK_CAP = 1024

/**
 * 已剪节点目录（`prunedNodeIndex`）明细上限（A5）：活体事务与账本重建都入账
 * （§8-11 修复后），每条明细含 firstLine 字符串，会话内随事务逐笔增长——本上限
 * 是它的有界化：超限淘汰 seq 数值最小（最旧）的明细；**计数不受影响**——
 * `prunedNodeTotal` 单调累计，`/argp` 报数用它，而不是 Map 的当前长度。
 */
export const DEFAULT_PRUNED_INDEX_CAP = 4096

/** 焦点尾窗降级的触发线：最新轮 A/R 字节占全部 A/R 字节的比例。 */
export const FOCUS_TURN_SHARE_THRESHOLD = 0.5

/**
 * 焦点名额（2.2.1 包二 A1，用户 2026-11-26 裁定形态）：非升级态下焦点区按位置从新到旧
 * 排名，最新的 {@link FOCUS_QUOTA_GROUPS} 组仍硬保护；**超出名额的组只有「全组 R 均被
 * superseded 判据判死」才降级整组离场**（事实门控——放宽的是位置门，从不放宽事实门）。
 * barrier/附件组豁免不占名额；open 区（本轮协议现场）不入降级带；升级态（占比≥50% ∧
 * 组>10）走原 FOCUS_GROUP_CAP 无事实离场路径，语义不变。固化值，不进设置。
 */
export const FOCUS_QUOTA_GROUPS = 20

/** 名额预算比例 δ（包二）：δ·W_eff 装不下名额组数（按组均字节折算）时名额收缩；
 *  分母 W_eff（ρ·W_eff 先例）。窗未知（manual/无快照）回退 N={@link FOCUS_QUOTA_GROUPS}。 */
export const FOCUS_QUOTA_BUDGET_RATIO = 0.3

/**
 * 墙夹剪鲜面地板（issue #9 根修，2026-12-19）：slimWall 的豁免下限=末 N 轮
 * （保护线 = latestTurn−N+1，**位置线**计算、clone turn=0 随位收编），与组剪保护线
 * （focalTurns 形）取 min 成墙的最终保护线；落保护区的候选逐枚跳过，保护区无锚 ⇒
 * 整笔保守不剪。语义=**墙通道**的豁免地板，只管组剪未剪的留存者（组剪规则零变更）；
 * 与降级名额（FOCUS_QUOTA_GROUPS，组剪事实门的位置门放宽上界）和焦点 cap
 * （FOCUS_GROUP_CAP，升级态降级上限）正交——三数各司一职，非同一保护窗。
 * 先例参照 MiniMax Code model-switch aging 的末 5 轮保护。固化值，不进设置。
 */
export const SLIM_WALL_FRESH_TURNS = 5

/**
 * 落地剪统一宿主几何（FAC-50 方案C，2026-12-23）：arrived 通道弃 CLIP_SHAPE 工具
 * 五形与 CLIP_MIN_SAVING_CHARS 收益闸，改为宿主 pruner 同款单形——超阈即剪、保留
 * 头 4096 尾 1024。**阈值为唯一触发参数**：8192−5120−标记预留在数学上恒保证
 * 节省 ≥2900，min-saving 闸在此形下死文（probe7 实测微枚 0，不设）。
 * 适用范围=arrived-only（数据门实裁：同换 wall/组剪则 compact 墙候选面剪收益 −61%，
 * 见 decision-ledger FAC-50）；wall/组剪继续消费 CLIP_SHAPE 五形，字节不动。
 * 固化值，不进设置（行只带开关不带参数）。
 */
export const SLIM_ARRIVED_THRESHOLD_CHARS = 8192
export const SLIM_ARRIVED_HEAD_CHARS = 4096
export const SLIM_ARRIVED_TAIL_CHARS = 1024

// 2.3.3 曾把出口闸塌缩为占用率线 line=W_eff（退役原 DEFAULT_EGRESS_OUTPUT_RATIO=0.25 /
// DEFAULT_EGRESS_MARGIN_RATIO=0.02），前提=贴线截断可恢复、下一 pre-step 有反应网收手。
// 2.8.0 证伪该前提（截断即死宿主：服务端钳 max_tokens→W−prompt，turn/end max-tokens
// 直接令 headless rc=1，clamp 闩与 400 网都等不到下一帧）⇒ 缺省线改为镜像宿主钳位
// 谓词的可兑现线 line = W_eff − maxTokens − ε；占用率线降级为 ARGP_FACTOR_EGRESS=occupancy
// 显式档。历史 2.3.3 论证见 CHANGELOG [2.3.3]，改判依据见 CHANGELOG [2.8.0]。

/** 可兑现线欠估余量比例（ARGP 投影 = usage 锚点 + 增量估算，残差约 0.4%）；宿主自身
 *  fitOutputCap 的 32K/¼ margin 不继承（那是替宿主 chars/4 估算买的保险，不重复买）。 */
export const DEFAULT_EGRESS_MARGIN_RATIO = 0.01
/** 欠估余量下限（小窗上 1% 小于单枚工具调用时兜底）。 */
export const DEFAULT_EGRESS_MARGIN_MIN_TOKENS = 512
/** 预算三源全缺时的兜底档（不兑现一个自己不知道的许诺：退回占用率线并 warn）。 */
export const DEFAULT_EGRESS_OUTPUT_RATIO = 0.25

/**
 * search_history 输出协议档位（design-prose-keyword-recall §1.2/D5/D9/D11 单点；
 * SH7 机器锁数）：缺省铺满 N≤FLAT_N→FLAT_TOK/原子、N≤FACET_N→MID_TOK、
 * N>FACET_N→分布档（不列）；显式 limit 页→PAGE_TOK；TF 饱和=BM25 饱和项整数形；
 * live 行合并阈值（P9/S10）。
 */
export const RECALL_SEARCH_FLAT_N = 20
export const RECALL_SEARCH_FLAT_TOK = 100
export const RECALL_SEARCH_MID_TOK = 20
export const RECALL_SEARCH_FACET_N = 250
export const RECALL_SEARCH_PAGE_TOK = 200
export const RECALL_SEARCH_TF_CAP = 10
export const RECALL_SEARCH_LIVE_MERGE_K = 5
