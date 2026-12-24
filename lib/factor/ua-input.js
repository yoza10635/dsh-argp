/** 已浓缩形态（二次浓缩禁令；与 constants.DEFAULT_SKIP_CONTEXT_FORMS 同名单）。 */
export const SKIP_SUMMARY_FORMS = ['relay', 'notice'];
/**
 * 宿主每请求**再注入**的上下文三件套（实机铁证 2026-11-25 三域影子对照：prose 域
 * 32K 会话 skill-catalog 注入 4 次 ×8.5KB——压缩驱逐后宿主立即重新注入）。驱逐它们
 * 释放的是**假量**（下一请求原样回来），喂进摘要 transcript 还白烧 LLM token。
 * 焦点域 30KB AGENTS.md 词汇表曾被计为可浓缩散文 10972 tok，把「不该摘」的 B-6
 * 场景误判成「摘」（影子对照抓出的口径 bug）。
 */
export const HOST_REINJECTED_FORMS = ['instructions', 'snapshot', 'catalog'];
export const HOST_REINJECTED_KINDS = ['agent-instructions', 'runtime-context', 'skill-catalog'];
export function classifyUaAtom(atom, probe, hostReinjected = 'prose') {
    if (atom.type === 'X')
        return 'excluded';
    // 已浓缩的 U-info 聚合副本（sourceSeq 即识别判据）：禁二次浓缩。
    if (atom.type === 'U' && atom.sourceSeq !== undefined)
        return 'excluded';
    // D1 barrier 拆族（image-prune v5 §5，c4 批）：**显式限定 atom.type === 'U'** ∧
    // 不含 file——A 侧带图维持 barrier（A 的图会被摘要真吞），R 侧图归图剪通道管亦
    // barrier，含 file 的 U 不桩化亦 barrier。probe.image/file 由构造处（buildProbes）
    // 臂闸门控产出——行关态两字段恒缺席 ⇒ 本分叉短路回现行 barrier，字节零漂移。
    const d1ImageU = atom.type === 'U' && probe.image === true && probe.file !== true;
    if (probe.attachment && !d1ImageU)
        return 'barrier';
    if (atom.type === 'U') {
        if (probe.form !== undefined && SKIP_SUMMARY_FORMS.includes(probe.form))
            return 'excluded';
        if (hostReinjected === 'exclude') {
            // 宿主再注入三件套：form/kind 双通道命中皆排除（真 user 消息 kind='user'、
            // form=undefined，不受影响）。
            if (probe.form !== undefined && HOST_REINJECTED_FORMS.includes(probe.form))
                return 'excluded';
            if (probe.kind !== undefined && HOST_REINJECTED_KINDS.includes(probe.kind))
                return 'excluded';
        }
        // 纯图无文 U（eventTextOf 只认 text/tool-call/tool-result-text ⇒ 此类原子
        // atom.text===''，五轮 P1-② 已代核）：显式 excluded 向=**常驻不摘**（至宿主
        // offload 接管，设计固有盲区如实披露）——落 textA 会进 proseCharsAll 度量与
        // 回放，与常驻语义矛盾（image-prune v5 §5）。
        if (d1ImageU && atom.text.trim() === '')
            return 'excluded';
        return 'textA';
    }
    if (atom.type === 'A')
        return atom.toolCallIds.length > 0 ? 'toolCallA' : 'textA';
    return 'rPair';
}
