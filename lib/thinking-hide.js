/** marker 事件类型名（appendPluginRecord 与投影共用单一名源；plugin: 前缀为宿主语法闸硬要求）。 */
export const THINKING_HIDE_EVENT = 'plugin:argp/thinking-hide';
/**
 * 桩文本：逐枚以**被隐消息的事件 seq** 定址 ⇒ 同会话内逐枚唯一（反仿写的本体），
 * ≈2 tok。形 `[trunc·<seq>]`（2026-12-07 官方 T2 探针 200 实锤；非 `[elided` 族、
 * 非 STUB_PREFIX——与 consolidateTombstones/桩识别判据零相撞）。
 */
export function thinkingHideStub(seq) {
    return '[trunc·' + seq + ']';
}
/**
 * 400 自愈签名：官方文档执法句 "The `reasoning_content` in the thinking mode must be
 * passed back to the API."。判据取两段稳定子串（大小写不敏感），不锁全句——错误体
 * 前缀/引号风格属端点自由。导出为纯谓词供锁与 request-error 臂同源。
 */
export function isThinkingObligation400(message) {
    if (typeof message !== 'string' || message.length === 0)
        return false;
    const m = message.toLowerCase();
    return m.includes('reasoning_content') && m.includes('must be passed back');
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isSeq(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
}
/** 深冻结（投影产物与宿主 derive 缓存同纪律；本地实现，零依赖）。 */
function deepFreeze(value) {
    if (value !== null && typeof value === 'object') {
        for (const inner of Object.values(value))
            deepFreeze(inner);
        Object.freeze(value);
    }
    return value;
}
function isReasoningBlock(block) {
    return isRecord(block) && block['type'] === 'reasoning';
}
/**
 * 纯投影：一条 marker 事件 ⇒ 目标 seq 的改写消息表（last-wins 覆盖先前 marker）。
 * 目标已隐成同形（base 无 reasoning 而 mode='del'）⇒ 跳过（幂等）；mode='stub' 且
 * base 无 reasoning（此前被 del 过 ⇒ 400 自愈翻桩面）⇒ 头插一枚桩块补回字段。
 */
export const thinkingHideProjection = {
    type: THINKING_HIDE_EVENT,
    project(event, context) {
        const messages = new Map();
        const data = event.data;
        if (!isRecord(data) || !Array.isArray(data['targets']))
            return messages;
        const nodes = new Set(context.nodes);
        for (const raw of data['targets']) {
            if (!isRecord(raw) || !isSeq(raw['seq']))
                continue;
            const seq = raw['seq'];
            const mode = raw['mode'] === 'stub' ? 'stub' : raw['mode'] === 'del' ? 'del' : undefined;
            if (mode === undefined)
                continue;
            if (!nodes.has(seq))
                continue;
            const source = context.events[seq - context.baseSeq];
            if (source?.type !== 'assistant/message')
                continue;
            const base = (context.messages.get(seq)
                ?? source.data['message']);
            const content = base['content'];
            if (!Array.isArray(content))
                continue;
            let next = undefined;
            if (mode === 'del') {
                if (!content.some(isReasoningBlock))
                    continue;
                next = content.filter(b => !isReasoningBlock(b));
            }
            else {
                const stub = { type: 'reasoning', text: thinkingHideStub(seq) };
                const first = content.findIndex(isReasoningBlock);
                if (first < 0)
                    next = [stub, ...content];
                else {
                    // 多枚 reasoning 块归并成一枚桩（同 seq 文本相同，重复即噪声）；首枚原位替换。
                    // 按下标判首枚（不用引用相等——同一块对象可能在 content 里出现多次）。
                    next = [];
                    for (let i = 0; i < content.length; i += 1) {
                        if (isReasoningBlock(content[i])) {
                            if (i === first)
                                next.push(stub);
                            continue;
                        }
                        next.push(content[i]);
                    }
                }
            }
            messages.set(seq, deepFreeze({ ...base, content: next }));
        }
        return messages;
    },
};
/** debug 行（不进 UI：本批零回执，用户契约裁定——普通摘要也不提 thinking）。 */
export function thinkingHideDebugLine(stats) {
    return '[argp-hide-thinking] del=' + stats.del + ' stub=' + stats.stub
        + ' slot=' + stats.slot + ' covered=' + stats.skipped
        + ' mode=' + (stats.stubMode ? 'stub' : 'del')
        + ' marker=' + (stats.markerSeq ?? 'none');
}
