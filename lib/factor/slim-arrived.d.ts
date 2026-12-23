/**
 * 落地精简通道本尊（arrived 态；调用方 = engine-trigger pre-step 落地瘦身臂）。
 *
 * 自 `factor/engine.ts` `FactorEngine.slimArrivals` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：
 * `this.`⇒`host.` 机械替换 + 去缩进两格；docblock 随本尊搬家）。发射走
 * `emitSlimTxPlan` 直接 import——本通道无实例 patch 钩，不留契约臂（对照
 * engine-plan `compactByDispatch` 的契约臂先例：此处裁判锁全部经公共方法，
 * 方法体搬家即可）。窄宿主 = engine 成员同名的结构子集；import 图零回边。
 */
import type { Session } from '@deepseek-ai/dsh-session';
import type { SeqSet } from '../seq-bitset.ts';
import { type SlimEmitHost } from './slim-emit.ts';
export interface SlimArrivedHost extends SlimEmitHost {
    /** 瘦身档位读侧（ZK1：env 唯一通道；与 engine `SlimMode` 同字面）。 */
    cfg: {
        slimMode: 'off' | 'arrived';
    };
    /** 会话因子态结构子集（落地游标 + 瘦身入账位；同一引用，协变于 SlimEmitHost 形）。 */
    stateOf(session: Session): {
        arrivedUpToSeq: number;
        slimmedSeqs: Set<number>;
    };
    shadowedSeqs(session: Session): SeqSet;
}
/**
 * 落地精简（arrived 态；调用方 = argp-engine pre-step，钩位 = bindSession/
 * skipPresets 之后的破坏性路径侧）。契约全文见 in-place-slim.ts 文件头，
 * 时机语义单态（随剪对照案已退役）。**FAC-50 二态姿势选择器（2026-12-23）**：
 *  - 行闸（上）：`isSlimArrivedArmed()` false ⇒ 整体空转=**方案B**（落地剪退场，
 *    瘦身回归 compact；行组件 `argp-slim-arrived` 挂载即 arm，env off 仍在更上游）；
 *  - **方案C 一视同仁**：候选族不分工具类型——工作集族豁免与日志路径闸 arrived
 *    接线面随姿势退役（=宿主剪姿，找回走归因桩+指南）；唯一保留闸=**召回族例外**
 *    （用户裁定「召回豁免是必须的」：剪不吃自己的找回面，召回副本再入桩=闭合自噬，
 *    机制 bug 非姿势选项——保留它 C 才自洽=每枚剪有整枚找回路）；
 *  - 几何=ARRIVED_GEOMETRY 统一宿主形（8192 阈单判据，五形与收益闸弃，probe7）；
 *  - 附件结构守卫保留（hasAttachmentBlocks 预筛）：宿主 pruneContent 保非 text 块、
 *    本通道的整 content 替换形做不到块保留——probe8 实测 >8192 触发面含附件块 0 枚
 *    （零行为差），保守保块形，如实披露于此；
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
export declare function slimArrivalsPlan(host: SlimArrivedHost, session: Session): void;
