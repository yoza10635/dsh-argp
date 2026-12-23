/**
 * 瘦身发射事务本尊（slim 层唯一事务形）。
 *
 * 自 `factor/engine.ts` `FactorEngine.emitSlimTx` 逐字拆出（治理 2026-12-09 §B2 四通道批（2026-12-10），零转录：
 * `this.`⇒`host.` 机械替换 + 去缩进两格；原 docblock 随本尊搬家，见下）。
 * 窄宿主 `SlimEmitHost` = engine 类成员同名的结构子集，调用方
 * `this as unknown as SlimEmitHost` 直传（循 CompactPlanHost/EngineHooksHost 先例）。
 * import 图零回边：只依赖叶子模块与宿主包。
 */
import type { Session } from '@deepseek-ai/dsh-session';
import { type PruneTxHost } from '../prune-tx.ts';
import type { RTagInput } from './factor-atoms.ts';
import { type SlimCandidateInput, type SlimChannelGeometry } from './in-place-slim.ts';
import type { FactorLedger } from './factor-ledger.ts';
export interface SlimEmitHost {
    /** 组合根窄宿主（prune-tx 契约面）：日志 / 会话运行时态（出身命令 ID 瞬态位在桶内）。 */
    host: Pick<PruneTxHost, 'log' | 'stateOf'>;
    /** 账本（双栖入账面；类成员同名）。 */
    ledgerOf(session: Session): FactorLedger;
    /** 会话因子态结构子集（瘦身入账位；与全量 SessionFactorState 同一引用）。 */
    stateOf(session: Session): {
        slimmedSeqs: Set<number>;
    };
}
/**
 * 瘦身发射段（slim 层**唯一**事务形）：start → summary（全跨度 claim）→ 逐枚
 * prune + 单节点 replace（头尾桩克隆 tool/result，callId 逐字）→ end → 双栖入账
 * （addPruned + slimmedSeqs）→ 锚点全量重估。span 守卫/配对护栏/error-end 兜底
 * 逐字共用；日志前缀由时机案别给出（`[argp-slim/arrived]` / `[argp-slim/wall]`），
 * 模式字样不得进任何模型可见面。
 */
export declare function emitSlimTxPlan(host: SlimEmitHost, session: Session, selection: SlimCandidateInput[], tagsBySeq: ReadonlyMap<number, RTagInput>, openTurn: number, caseLabel?: 'arrived' | 'wall', geo?: SlimChannelGeometry | null): void;
