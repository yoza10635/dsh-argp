import { SLIM_WALL_FRESH_TURNS } from "../constants.js";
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
 *  - 鲜面地板（issue #9 根修，2026-12-19）：保护线 = min(组剪保护线, latestTurn −
 *    SLIM_WALL_FRESH_TURNS + 1)，**位置线**收编（克隆 turn=0 随位不入剪）——落保护区
 *    （含开区未见面）的候选逐枚跳过；保护线在面上无锚 ⇒ 整笔保守不剪（宁空剪不错剪
 *    鲜面）。首见断言（常态静默）：候选 seq 若仍越过末条 assistant/message（模型未见
 *    而地板漏收）⇒ 逐枚跳过 + warn 探针，防未来保护线语义漂移静默重开 #9 破口；
 *  - 候选只认工作集族（**单维度分类**：路径例外收编在 working-set-tools 谓词层，
 *    日志形 read 已属档案族不入本闸；召回族两侧都不进——落地侧已排除，墙侧同闸）
 *    ∧ 面存活 ∧ ∉shadowed ∧ ∉已瘦 ∧ 克隆 root=自身 ∧ 无附件 ∧ 文本达瘦身阈；
 *  - 发射形与 arrived 完全同源（emitSlimTx 单事务形），只换日志案别（'wall'）。
 */
export function slimWallPlan(host, session, fresh) {
    if (host.cfg.slimMode !== 'arrived')
        return;
    const openTurn = detectOpenTurn(session);
    if (openTurn === null || openTurn < 0) {
        host.host.log.info('[argp-slim/wall] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本笔墙夹剪跳过');
        return;
    }
    // 鲜面保护线：地板以最新轮（含开区）回推 N 轮，与组剪保护线取 min（同钟对齐 ⇒
    // 组剪判留的鲜面墙必不咬；地板 ⇒ 焦点轮外的热操作数也不咬）。
    const latestKnown = fresh?.latestTurn !== undefined && Number.isFinite(fresh.latestTurn)
        ? Math.max(fresh.latestTurn, openTurn)
        : openTurn;
    const freshFromTurn = Math.min(fresh?.protectFromTurn ?? Number.POSITIVE_INFINITY, latestKnown - SLIM_WALL_FRESH_TURNS + 1);
    const st = host.stateOf(session);
    const eventLog = sessionEvents(session);
    const shadowed = host.shadowedSeqs(session);
    const surfaceNodes = session.surface.nodes;
    const raw = [];
    let freshFromPos = Number.POSITIVE_INFINITY;
    let pos = -1;
    for (const seq of surfaceNodes) {
        pos += 1;
        const ev = eventLog[seq];
        if (ev === undefined)
            continue;
        const evTurn = ev.data?.['turn'];
        if (freshFromPos === Number.POSITIVE_INFINITY && typeof evTurn === 'number' && evTurn >= freshFromTurn) {
            freshFromPos = pos;
        }
        if (ev.type !== 'tool/result' || ev.data === undefined)
            continue;
        if (st.slimmedSeqs.has(seq) || shadowed.has(seq))
            continue;
        if (!resolveRootSeqs(eventLog, seq).includes(seq))
            continue;
        // 免疫钉（image-prune c3 **勿调顺序**）：同 slim-arrived——附件守卫先于取文，
        // 且此处 textRaw 为发射侧取材，必须保持未投影 rawEventText（投影只属召回侧单点）。
        if (hasAttachmentBlocks(ev.data))
            continue;
        const textRaw = rawEventText(session, seq);
        if (textRaw === null)
            continue;
        const turnRaw = ev.data['turn'];
        raw.push({ seq, turn: typeof turnRaw === 'number' ? turnRaw : openTurn, text: textRaw.text, pos });
    }
    if (raw.length === 0)
        return;
    if (freshFromPos === Number.POSITIVE_INFINITY) {
        host.host.log.info('[argp-slim/wall] 鲜面保护线（turn≥' + freshFromTurn + '）在面上无锚 ⇒ 保守：本笔墙夹剪跳过');
        return;
    }
    const cwd = session.header?.cwd
        ?? sessionCwdFromEvents(eventLog);
    const tagsBySeq = tagRsFromLog(eventLog, cwd, seq => resolveRootSeqs(eventLog, seq));
    // 首见断言基准：面上最后一条 assistant/message——其后 tool/result 尚未随任何请求
    // 发出（compactIfNeeded 在下一次请求组装前跑），模型从未见过。
    let lastAssistantSeq = -1;
    for (let i = eventLog.length - 1; i >= 0; i -= 1) {
        if (eventLog[i]?.type === 'assistant/message') {
            lastAssistantSeq = i;
            break;
        }
    }
    const cands = [];
    let exempted = 0;
    let unseenSkipped = 0;
    for (const c of raw) {
        const input = tagsBySeq.get(c.seq);
        if (input === undefined)
            continue;
        // 族闸即单维度分类全判（路径例外在谓词层收编，日志形 read 属档案族不入本闸）。
        if (!isWorkingSetTool(input.tool, input.tags.files))
            continue;
        if (c.pos >= freshFromPos) {
            exempted += 1;
            continue;
        }
        if (lastAssistantSeq >= 0 && c.seq > lastAssistantSeq) {
            unseenSkipped += 1;
            continue;
        }
        cands.push({ seq: c.seq, turn: c.turn, tool: input.tool, text: c.text });
    }
    if (unseenSkipped > 0) {
        host.host.log.warn('[argp-slim/wall] 首见断言：' + unseenSkipped
            + ' 枚候选越过末条 assistant/message（模型未见）⇒ 逐枚跳过；保护线应已覆盖，请查地板漂移');
    }
    if (exempted > 0) {
        host.host.log.info('[argp-slim/wall] 鲜面豁免 ' + exempted + ' 枚（保护线 turn≥' + freshFromTurn
            + '，地板 ' + SLIM_WALL_FRESH_TURNS + ' 轮 ∪ 组剪保护）');
    }
    const selection = selectSlimCandidates(cands);
    if (selection.length === 0)
        return;
    emitSlimTxPlan(host, session, selection, tagsBySeq, openTurn, 'wall');
}
