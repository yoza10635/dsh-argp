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
export function planFocusTail(atoms, surfaceSeqs, opts) {
    const empty = {
        escalated: false, focusSeqs: new Set(), groupCount: 0, latestTurnGroupCount: 0, latestTurnShare: 0,
        demotedGroups: [], quotaUsed: opts.quotaGroups,
    };
    if (!Number.isFinite(opts.protectFromTurn) || opts.cap <= 0)
        return empty;
    const atomBySeq = new Map();
    let allChars = 0;
    let latestChars = 0;
    for (const a of atoms) {
        // U 也入位置表：focalFromPos 要落在本轮 user 消息之后，clone A/R 的 turn=0
        // 才能被位置线收进焦点区（占比仍只算 A/R，U 不是可剪面）。
        atomBySeq.set(a.seq, a);
        if (a.type !== 'A' && a.type !== 'R')
            continue;
        allChars += a.text.length;
        if (a.turn === opts.latestTurn)
            latestChars += a.text.length;
    }
    const latestTurnShare = allChars > 0 ? latestChars / allChars : 0;
    // 位置守卫：焦点区起点 = 首个 turn ≥ 边界的 surface 位置（覆盖 clone turn=0）。
    let focalFromPos = Number.POSITIVE_INFINITY;
    for (let i = 0; i < surfaceSeqs.length; i += 1) {
        const atom = atomBySeq.get(surfaceSeqs[i]);
        if (atom !== undefined && atom.turn >= opts.protectFromTurn) {
            focalFromPos = i;
            break;
        }
    }
    if (!Number.isFinite(focalFromPos))
        return { ...empty, latestTurnShare };
    const posOf = new Map();
    for (let i = 0; i < surfaceSeqs.length; i += 1)
        posOf.set(surfaceSeqs[i], i);
    const rByCall = new Map();
    for (const a of atoms) {
        if (a.type !== 'R' || a.toolCallIds[0] === undefined)
            continue;
        const cid = a.toolCallIds[0];
        const list = rByCall.get(cid);
        if (list === undefined)
            rByCall.set(cid, [a]);
        else
            list.push(a);
    }
    const groups = [];
    for (const a of atoms) {
        if (a.type !== 'A' || a.toolCallIds.length === 0)
            continue;
        const pos = posOf.get(a.seq);
        if (pos === undefined || pos < focalFromPos)
            continue;
        const defined = a.toolCallIds.flatMap(cid => rByCall.get(cid) ?? []);
        groups.push({ aSeq: a.seq, turn: a.turn, pos, seqs: [a.seq, ...defined.map(r => r.seq)] });
    }
    groups.sort((a, b) => a.pos - b.pos);
    const latestTurnGroupCount = groups.filter(g => g.turn >= opts.latestTurn).length;
    const escalated = latestTurnGroupCount > opts.cap && latestTurnShare >= opts.shareThreshold;
    const focusSeqs = new Set();
    if (escalated) {
        for (const g of groups.slice(-opts.cap))
            for (const seq of g.seqs)
                focusSeqs.add(seq);
    }
    // A1 降级带（2.2.1 包二，仅非升级态）：open 区组不入带（本轮协议现场）；附件组豁免
    // 不占名额（附件本就不可文本召回，位置保护对它是恒保护）。可排名组按位置从新到旧
    // 取最新 quotaUsed 组仍硬保护，更旧的进候选带——**事实门**（全组 R 判死）在 decide
    // 裁决，这里只出位置与组形。名额 = min(N, ⌊δ·W_eff·cpt / 组均字节⌋)，下限 1；
    // 窗未知/折算不可得 ⇒ 回退 N（manual/无快照字节兼容旧形态）。
    let openFromPos = Number.POSITIVE_INFINITY;
    if (opts.openTurn !== null) {
        for (let i = 0; i < surfaceSeqs.length; i += 1) {
            const atom = atomBySeq.get(surfaceSeqs[i]);
            if (atom !== undefined && atom.turn >= opts.openTurn) {
                openFromPos = i;
                break;
            }
        }
    }
    const rankable = groups.filter(g => g.pos < openFromPos && !g.seqs.some(s => opts.attachmentSeqs.has(s)));
    const rankableChars = rankable.reduce((n, g) => n + g.seqs.reduce((m, s) => m + (atomBySeq.get(s)?.text.length ?? 0), 0), 0);
    const avgGroupChars = rankable.length > 0 ? rankableChars / rankable.length : 0;
    const budgetChars = opts.windowEffTokens !== undefined && opts.windowEffTokens > 0
        && opts.charsPerToken > 0 && avgGroupChars > 0
        ? opts.quotaBudgetRatio * opts.windowEffTokens * opts.charsPerToken
        : undefined;
    const quotaUsed = budgetChars === undefined
        ? opts.quotaGroups
        : Math.max(1, Math.min(opts.quotaGroups, Math.floor(budgetChars / avgGroupChars)));
    const demotedGroups = escalated ? []
        : rankable.slice(0, Math.max(0, rankable.length - quotaUsed)).map(g => [...g.seqs]);
    return {
        escalated, focusSeqs, groupCount: groups.length, latestTurnGroupCount, latestTurnShare,
        demotedGroups, quotaUsed,
    };
}
