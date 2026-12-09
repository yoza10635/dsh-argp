import { detectOpenTurn, rawEventText, resolveRootSeqs, sessionEvents } from "../log-access.js";
import { hasAttachmentBlocks, sessionCwdFromEvents, tagRsFromLog } from "./factor-atoms.js";
import { isWorkingSetTool } from "./working-set-tools.js";
import { selectSlimCandidates } from "./in-place-slim.js";
import { emitSlimTxPlan } from "./slim-emit.js";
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
export function slimWallPlan(host, session) {
    if (host.cfg.slimMode !== 'arrived')
        return;
    const openTurn = detectOpenTurn(session);
    if (openTurn === null || openTurn < 0) {
        host.host.log.info('[argp-slim/wall] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本笔墙夹剪跳过');
        return;
    }
    const st = host.stateOf(session);
    const eventLog = sessionEvents(session);
    const shadowed = host.shadowedSeqs(session);
    const surfaceNodes = session.surface.nodes;
    const raw = [];
    for (const seq of surfaceNodes) {
        const ev = eventLog[seq];
        if (ev === undefined || ev.type !== 'tool/result' || ev.data === undefined)
            continue;
        if (st.slimmedSeqs.has(seq) || shadowed.has(seq))
            continue;
        if (!resolveRootSeqs(eventLog, seq).includes(seq))
            continue;
        if (hasAttachmentBlocks(ev.data))
            continue;
        const textRaw = rawEventText(session, seq);
        if (textRaw === null)
            continue;
        const turnRaw = ev.data['turn'];
        raw.push({ seq, turn: typeof turnRaw === 'number' ? turnRaw : openTurn, text: textRaw.text });
    }
    if (raw.length === 0)
        return;
    const cwd = session.header?.cwd
        ?? sessionCwdFromEvents(eventLog);
    const tagsBySeq = tagRsFromLog(eventLog, cwd, seq => resolveRootSeqs(eventLog, seq));
    const cands = [];
    for (const c of raw) {
        const input = tagsBySeq.get(c.seq);
        if (input === undefined)
            continue;
        if (!isWorkingSetTool(input.tool))
            continue;
        cands.push({ seq: c.seq, turn: c.turn, tool: input.tool, text: c.text });
    }
    const selection = selectSlimCandidates(cands);
    if (selection.length === 0)
        return;
    emitSlimTxPlan(host, session, selection, tagsBySeq, openTurn, 'wall');
}
