/**
 * 事件触发隐思考·计划面（纯计划；发射与投影见 `../thinking-hide.ts`）。
 *
 * 自 `factor/engine.ts` `FactorEngine.planThinkingHide` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：
 * `this.`⇒`host.` 机械替换 + 去缩进两格；docblock 随本尊搬家，其中「触发接线在
 * ArgpEngine」指组合根侧，随 B2-1 改名现名 `Engine`，别名链不断）。窄宿主 =
 * `{ cfg.focalTurns, observe }` 结构子集；焦点尾窗复用 `focus-tail.ts`；
 * import 图零回边。`mutation-ledger` EV-TH2/TH3 两枚锚随迁本文件。
 */
import type { Session } from '@deepseek-ai/dsh-session';
import type { Atom } from '../argp-types.ts';
import type { RTagInput } from './factor-atoms.ts';
import { type ThinkHideTarget } from '../thinking-hide.ts';
export interface PlanThinkingHideHost {
    cfg: {
        focalTurns(): number;
    };
    /** 观察路结构子集（原子集 + 面事实视图；返回含 cwd/账本图为协变兼容。
     *  image-prune §2-C2：barrier 消费面键视图——行关态=根图别名逐字节照旧）。 */
    observe(session: Session): {
        atoms: Atom[];
        surfaceTagsBySeq: Map<number, RTagInput>;
    };
}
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
export declare function planThinkingHidePlan(host: PlanThinkingHideHost, session: Session, opts: {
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
