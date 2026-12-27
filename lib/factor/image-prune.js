import { asSeq, asSeqs, detectOpenTurn, sessionEvents } from "../log-access.js";
import { DEFAULT_CHARS_PER_TOKEN } from "../constants.js";
import { visibleCharStats } from "../budget.js";
import { estTokensFromStats } from "../cjk.js";
import { indexCalls } from "./factor-atoms.js";
import { isImagePruneArmed } from "./image-prune-arm.js";
import { isRecallViewTool } from "./recall-tools.js";
import { buildImageStub } from "./image-projection.js";
/** 闸③限额比例：每笔压缩事务回收估算 ≤ 声明窗 × 本比例（设计稿 §3 固定比例）。 */
export const IMAGE_PRUNE_RECLAIM_RATIO = 0.25;
/** 无 dims 图块的平估视觉 token（披露常数；§8.2 实测前口径，主流定价带保守上界）。 */
export const IMAGE_VISUAL_TOKENS_FALLBACK = 1000;
/** 有 dims 图块的瓦片面积估（Anthropic 同款 tile 式：max(85, ceil(w·h/750))）。 */
export function estimateImageVisualTokens(ref) {
    const w = ref.width;
    const h = ref.height;
    if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        return IMAGE_VISUAL_TOKENS_FALLBACK;
    }
    return Math.max(85, Math.ceil((Math.trunc(w) * Math.trunc(h)) / 750));
}
const ZERO = { replacedAtoms: 0, prunedImages: 0, reclaimTokens: 0, budgetTokens: 0 };
/**
 * 同 collectImageBlocks 遍历序（data.content → message.content → o.content 递归）
 * 把前 k 枚 image 块原位换成 makeStub 文本块（块位保留=多图展示序不漂）。
 * 就地改克隆，遍历一次消费一计数——与收集面同序 ⇒ k 语义逐枚对齐。
 */
function replaceFirstImageBlocks(data, k, makeStub) {
    let left = k;
    const scan = (blocks) => {
        for (let i = 0; i < blocks.length && left > 0; i += 1) {
            const b = blocks[i];
            if (b === null || typeof b !== 'object')
                continue;
            const o = b;
            if (o.type === 'image') {
                blocks[i] = { type: 'text', text: makeStub(o) };
                left -= 1;
                continue;
            }
            if (Array.isArray(o.content))
                scan(o.content);
        }
    };
    if (Array.isArray(data['content']))
        scan(data['content']);
    const msg = data['message'];
    if (Array.isArray(msg?.content))
        scan(msg.content);
    return k - left;
}
/**
 * 图剪步主入（compactIfNeeded 内、decide 之前调用；行臂闸内建——行关=空转零日志，
 * 与 slim-arrived 行闸同款 boot 期静态纪律）。异常由调用方兜（引擎薄方法 try/catch），
 * 本函数内部发射级异常逐枚吞并 warn（单枚坏形不炸整步）。
 */
export function imagePruneStepPlan(host, session, opts) {
    if (!isImagePruneArmed())
        return ZERO;
    if (!Number.isFinite(opts.windowTokens) || opts.windowTokens <= 0)
        return ZERO;
    const openTurn = detectOpenTurn(session);
    if (openTurn === null || openTurn < 0) {
        // 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达（2.2.2 教训现役，slim 同款）。
        host.host.log.info('[argp-image-prune] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本步跳过');
        return ZERO;
    }
    const resolvePaths = host.imageAttachmentAccess !== undefined
        ? (host.imageAttachmentAccess() ?? (() => undefined))
        : (() => undefined);
    const events = sessionEvents(session);
    const shadowed = host.shadowedSeqs(session);
    const namesByCall = indexCalls(events);
    const budgetTokens = Math.ceil(opts.windowTokens * IMAGE_PRUNE_RECLAIM_RATIO);
    const cands = [];
    for (const a of host.host.atomize(session)) {
        if (a.type !== 'R')
            continue;
        if (shadowed.has(a.seq))
            continue;
        if (a.turn >= openTurn)
            continue; // 闸①现场轮
        if (a.turn >= opts.protectFromTurn)
            continue; // 闸①焦点轮（turn 制保守向）
        const cid = a.toolCallIds[0];
        if (typeof cid === 'string' && isRecallViewTool(namesByCall.get(cid)?.name ?? ''))
            continue; // 闸②找回族
        const ev = events[a.seq];
        if (ev?.seq !== a.seq || ev.data === undefined)
            continue; // 稠密 seq 不变式（review #6）：错位即保守跳过
        cands.push({ seq: a.seq, turn: a.turn, data: ev.data });
    }
    cands.sort((x, y) => x.turn - y.turn || x.seq - y.seq);
    // 闸③：逐枚（原子内展示序）累计，装不下即停。收集在预算内完成，克隆/发射在后
    // （可抛工作全部推后进行，无半途状态）。
    const picked = [];
    let remaining = budgetTokens;
    for (const c of cands) {
        if (remaining <= 0)
            break; // 预算已耗尽：后续候选克隆后必取 0 枚，直接停（review #3）
        const data = structuredClone(c.data);
        const stubs = [];
        for (const b of collectBlocksInOrder(c.data)) {
            const stub = buildImageStub(b, resolvePaths);
            const net = Math.max(0, estimateImageVisualTokens((b.attachment ?? {}))
                - Math.ceil(stub.length / DEFAULT_CHARS_PER_TOKEN));
            if (net > remaining)
                break; // 装不下即停（序完整，不跳拣）
            stubs.push(stub);
            remaining -= net;
        }
        const took = stubs.length;
        if (took === 0)
            continue;
        const replaced = replaceFirstImageBlocks(data, took, () => stubs.shift());
        if (replaced !== took)
            continue; // 防御：收集/替换面失配（理论不可达，同序同域）
        picked.push({ seq: c.seq, data, stubCount: took });
    }
    if (picked.length === 0)
        return { ...ZERO, budgetTokens };
    let replacedAtoms = 0;
    for (const p of picked) {
        try {
            session.append('tool/result', p.data, {
                surfaceOp: { op: 'replace', startSeq: asSeq(p.seq), endSeq: asSeq(p.seq) },
                sourceEventSeqs: asSeqs([p.seq]),
            });
            replacedAtoms += 1;
        }
        catch (e) {
            host.host.log.warn('[argp-image-prune] 单枚 replace 被拒（跳过本枚）：seq=' + p.seq
                + ' ' + (e instanceof Error ? e.message : String(e)));
        }
    }
    if (replacedAtoms === 0)
        return { ...ZERO, budgetTokens };
    const prunedImages = picked.reduce((n, p) => n + p.stubCount, 0);
    // 记账=桩文本入锚点全量重估（slim-emit 同构：防中间位替换副本被 delta 二次计价）。
    const rst = host.host.stateOf(session);
    const stats = visibleCharStats(session);
    rst.lastRealPromptTokens = Math.ceil(estTokensFromStats(stats.chars, stats.cjk));
    rst.lastRealOutTokens = 0;
    rst.lastRealAnchorSeq = session.seq;
    const reclaimTokens = budgetTokens - Math.max(0, remaining);
    host.host.log.info('[argp-image-prune] 图剪 ' + prunedImages + ' 枚图 / ' + replacedAtoms
        + ' 枚原子，估算回收 ~' + reclaimTokens + ' tokens（限额 ' + budgetTokens
        + '，openTurn=' + openTurn + '）');
    return { replacedAtoms, prunedImages, reclaimTokens, budgetTokens };
}
/** 收集遍历（与 replaceFirstImageBlocks/collectImageBlocks 同序同域）——预算内逐枚。 */
function collectBlocksInOrder(data) {
    const out = [];
    const scan = (blocks) => {
        if (!Array.isArray(blocks))
            return;
        for (const b of blocks) {
            if (b === null || typeof b !== 'object')
                continue;
            const o = b;
            if (o.type === 'image')
                out.push(o);
            scan(o.content);
        }
    };
    scan(data['content']);
    scan(data['message']?.content);
    return out;
}
