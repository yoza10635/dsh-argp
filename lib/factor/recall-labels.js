import { defineTool } from '@deepseek-ai/dsh-tools';
import { nodeStateOf, rawEventText, sessionEvents } from "../log-access.js";
import { currentTurnOf, recallBudgetState } from "../recall.js";
import { isImagePruneArmed } from "./image-prune-arm.js";
import { imagePathResolver, withImageProjection } from "./image-projection.js";
import { pushBounded } from "../telemetry.js";
import { DEFAULT_RECALL_LIMIT } from "../constants.js";
import { VOCAB_FACETS, facetOfKey } from "./factor-ledger.js";
/**
 * 工具调用的目标会话解析（1-2）：优先 exec.agent.session（agent loop 设置，多会话/
 * 子代理宿主下逐调用正确）。回退焦点绑定**只在引擎只见过一个会话时允许**（beta.1 评审
 * D2 同族：多会话宿主下 exec.agent 缺席的静默回退会把 B 会话的上下文喂给 A 的调用；
 * 单会话宿主与无 agent 上下文的测试路径不受影响）。
 */
export function sessionOfToolCall(exec, host) {
    const agent = exec?.agent;
    if (agent?.session !== undefined)
        return agent.session;
    return host.sessionCount() <= 1 ? host.session : null;
}
/**
 * 每轮召回**调用次数**上限（防循环安全阀，20）。主闸门是字符预算
 * （budgetRecallText 的 recallCharsUsed 窗口），本计数只拦病态循环。
 */
const RECALL_CALLS_PER_TURN_LIMIT = 20;
/** per-turn 安全阀（召回面工具共用）：轮变归零 → 判上限 → 计数。返回 true = 已拒绝。 */
export function recallCallBlocked(st, session) {
    const turn = currentTurnOf(session);
    if (st.recallTurn !== turn) {
        st.recallTurn = turn;
        st.recallCallsThisTurn = 0;
    }
    if (st.recallCallsThisTurn >= RECALL_CALLS_PER_TURN_LIMIT)
        return true;
    st.recallCallsThisTurn += 1;
    return false;
}
/**
 * 路径形标签的归一化尾段（后缀匹配用）：剥 document:/scope: 前缀、反斜杠归一、
 * 小写、剥 `./` 与前导 `/`。不含 `/`（单词名）返回 null——单词名走既有裸标签展开，
 * 不进后缀通道。
 */
function pathTailOf(wanted) {
    const stripped = wanted.startsWith('document:')
        ? wanted.slice('document:'.length)
        : wanted.startsWith('scope:') ? wanted.slice('scope:'.length) : wanted;
    let p = stripped.replace(/\\/g, '/').toLowerCase();
    while (p.startsWith('./'))
        p = p.slice(2);
    if (p.startsWith('/'))
        p = p.slice(1);
    if (p === '' || !p.includes('/'))
        return null;
    return p;
}
/** 裸标签（无 facet 前缀）的展开候选——查询向宽容，词表向 fail-closed 不冲突：
 *  出口渲染拦的是**进 prompt 的键**，这里放行的是**模型抄错形态的查询**。 */
const FACET_PREFIXES = ['document:', 'command:', 'errorcode:', 'scope:'];
/**
 * 查询标签解析单点（recall_history 与 search_history 共用；刀 B 从 recall 体抽出，
 * 行为逐字不变——KR/ZT/L 系锁全绿为准）：wanted 去重 → facet 精确/大小写两形展开 →
 * 路径后缀唯一归一（fail-closed 多候选不猜）。
 */
export function resolveQueryLabels(ledger, raw) {
    const wanted = [...new Set((Array.isArray(raw) ? raw : [])
            .map(l => (typeof l === 'string' ? l.trim() : '')).filter(l => l !== ''))];
    const keys = new Set();
    const unknown = [];
    for (const w of wanted) {
        if (facetOfKey(w) !== null) {
            if (ledger.stat(w) !== null)
                keys.add(w);
            else
                unknown.push(w);
            continue;
        }
        // 大小写两形都试：document 键是 canonical 小写形（盘符归一），模型手敲
        // `C:/...` 直拼查不中；errorcode 大小写敏感，只认索引里真实存在的形。
        const variants = new Set([w, w.toLowerCase()]);
        const hits = [];
        for (const v of variants)
            for (const p of FACET_PREFIXES) {
                const k = p + v;
                if (ledger.stat(k) !== null)
                    hits.push(k);
            }
        if (hits.length === 0)
            unknown.push(w);
        else
            for (const k of hits)
                keys.add(k);
    }
    // 路径后缀归一（2026-11-14 用户裁定；alpha4 T19/T30 实锤：模型猜相对路径标签，
    // 账本存绝对路径 ⇒ no-match 后模型放弃召回、凭记忆作答）。精确/展开都未命中的
    // 路径形标签做唯一后缀匹配；命中如实告知改写（模型下次用全形），多候选
    // fail-closed 列出候选绝不猜（与词表出口 fail-closed 同纪律）。
    const remapped = [];
    const ambiguous = [];
    for (const w of [...unknown]) {
        const tail = pathTailOf(w);
        if (tail === null)
            continue;
        const candidates = [...ledger.matchBySuffix('document:', tail), ...ledger.matchBySuffix('scope:', tail)];
        if (candidates.length === 1) {
            keys.add(candidates[0]);
            remapped.push(w + ' → ' + candidates[0]);
            unknown.splice(unknown.indexOf(w), 1);
        }
        else if (candidates.length > 1) {
            ambiguous.push(w + ' — suffix matches ' + candidates.length + ' ledger keys: '
                + candidates.slice(0, 5).join(', ') + (candidates.length > 5 ? ', …' : ''));
            unknown.splice(unknown.indexOf(w), 1);
        }
    }
    return { wanted, keys, unknown, remapped, ambiguous };
}
/**
 * 空想标签 miss 自带词表（2026-12-30 run6 实锤后的裁定）：miss 报文里直接带真实键，
 * 一步纠错——旧形只指路 `list_labels`，模型多半凭记忆再猜一轮。口径与
 * {@link resolveQueryLabels} 同源：子串重合度 = 键与空想查询（小写化）最长公共子串
 * 长度，字面口径、不 regex 不模糊，确定性由构造成立。
 *  - 被剪条目 ≤ VOCAB_HINT_FULL_MAX_ITEMS ⇒ 全量出键（小账本没有排序余地）；
 *  - 否则按重合度降序取 top VOCAB_HINT_TOP_N，tie 按时近（lastSeenTurn 新先）再按
 *    键字典序（显式断键）；无一重合度 >0 ⇒ 不出词表（不编造相关性，
 *    维持既有 list_labels 指路原样）。
 * 词表段单行 `[...]` 形（与 echo 系同族），VOCAB_HINT_MAX_CHARS 内**整键**截断
 * （截不下就少放一键，不截键名）。预算归属由调用侧决定：miss 全报文不经预算的
 * 支路单独过 budgetRecallText（发现类同付费），随 echo 进大报文的支路搭整段
 * 预算的便车——**不得双记账**。
 */
export const VOCAB_HINT_MAX_CHARS = 400;
export const VOCAB_HINT_TOP_N = 8;
export const VOCAB_HINT_FULL_MAX_ITEMS = 8;
/** 最长公共子串长度（字面口径；滚动行 DP，键/查询双侧短文本，成本有界）。 */
function lcsLen(a, b) {
    if (a === '' || b === '')
        return 0;
    let prev = new Array(b.length + 1).fill(0);
    let best = 0;
    for (let i = 1; i <= a.length; i += 1) {
        const cur = new Array(b.length + 1).fill(0);
        for (let j = 1; j <= b.length; j += 1) {
            if (a[i - 1] === b[j - 1]) {
                cur[j] = prev[j - 1] + 1;
                if (cur[j] > best)
                    best = cur[j];
            }
        }
        prev = cur;
    }
    return best;
}
/** miss 自带词表段；无可出内容（空账本/零重合/一行都装不下）⇒ null（报文保持原样）。 */
export function vocabularyHintForMiss(ledger, missed) {
    const rows = [];
    const seen = new Set();
    for (const f of VOCAB_FACETS)
        for (const r of ledger.vocabularyRows(f, 200).rows) {
            if (seen.has(r.key))
                continue;
            seen.add(r.key);
            rows.push({ key: r.key, count: r.count, turn: r.lastSeenTurn });
        }
    if (rows.length === 0)
        return null;
    const full = ledger.prunedCount <= VOCAB_HINT_FULL_MAX_ITEMS;
    let picked;
    let total = rows.length;
    if (full)
        picked = rows;
    else {
        // needle 面同样有界：wanted 已去重，再钳 8 枚防参数面病态膨胀。
        const needles = [...new Set(missed.map(w => w.toLowerCase()).filter(w => w !== ''))].slice(0, 8);
        const scored = rows
            .map(r => ({ key: r.key, count: r.count, turn: r.turn,
            score: Math.max(...needles.map(n => lcsLen(r.key.toLowerCase(), n))) }))
            .filter(r => r.score > 0)
            .sort((x, y) => y.score - x.score || y.turn - x.turn || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
        if (scored.length === 0)
            return null;
        total = scored.length;
        picked = scored.slice(0, VOCAB_HINT_TOP_N);
    }
    const head = '[pruned-ledger labels that exist — copy verbatim';
    const tailOpen = ' by overlap with your query; list_labels for all)';
    const fullOpen = ' (full vocabulary)';
    // 装钳位长度账按**最宽 note** 预支（top 形 S 位数 ≤ total 位数；full 形截断注
    // 'first S of N labels, char cap' 比全量注长）——预算按悲观上界走，出段必 ≤400。
    const noteWorst = full
        ? ' (first ' + total + ' of ' + total + ' labels, char cap)'
        : ' (top ' + total + ' of ' + total + tailOpen;
    const room = VOCAB_HINT_MAX_CHARS - head.length - noteWorst.length - 2;
    let body = '';
    let shown = 0;
    for (const r of picked) {
        const part = r.key + ' ×' + r.count;
        const candidate = body === '' ? part : body + ' · ' + part;
        if (candidate.length > room)
            break;
        body = candidate;
        shown += 1;
    }
    if (shown === 0)
        return null;
    const note = full
        ? (shown < total ? ' (first ' + shown + ' of ' + total + ' labels, char cap)' : fullOpen)
        : ' (top ' + shown + ' of ' + total + tailOpen;
    return head + note + ': ' + body + ']';
}
// 召回面工具名单单一事实源已抽至 recall-tools.ts（叶子模块）——P6-③ 裁定 2 的剪枝
// 识别与 2026-11-23 召回副本可见性裁决（factor-ledger 查询层）共用该名单，
// 从 factor-ledger 反向 import 本文件会成环。
/** keyword 通道文法闸（现由 search_history 消费；2.1.0 D8′ 迁出后 recall_history 不再用）。
 *  字面子串口径：不 regex（ReDoS）、不模糊、不嵌入——0-LLM 与确定性由 indexOf 语义天然成立。 */
export const KEYWORD_MIN_CHARS = 2;
export const KEYWORD_MAX_CHARS = 100;
/**
 * 注册因子臂召回两工具。`factor` 闭包捕获引擎的**同一个** FactorEngine 实例
 * （账本/epoch 与发射侧共享，构造期装配一次）。
 */
export function registerRecallLabels(ctx, factor, host) {
    const resolveSession = (exec) => sessionOfToolCall(exec, host);
    // ---- 取文单点 `recallSourceText`（image-prune c3，设计稿 §11.3）----
    // recall 三处取文（item 钻取 / outline 长度现算 / full 装配）必须同源：outline
    // 报的长度与 full 实际回喂的内容若一臂投影一臂不投影，长度账与内容当场撕裂。
    // 行关态 `isImagePruneArmed()` 恒 false ⇒ 返回值与 rawEventText 同一对象，
    // 字节零漂移由构造成立。路径解析走官方同款（attachments.imageHostPath +
    // fs.processPathFromHostPath），服务缺席=无路径兜底行（诚实文案，不编路径）。
    const imgResolve = imagePathResolver(ctx.get('attachments'), hp => ctx.get('fs')
        ?.processPathFromHostPath?.(hp));
    const recallSourceText = (session, seq) => {
        const raw = rawEventText(session, seq);
        if (raw === null || !isImagePruneArmed())
            return raw;
        const data = sessionEvents(session)[seq]?.data;
        const text = withImageProjection(raw.text, data, imgResolve);
        return text === raw.text ? raw : { ...raw, text };
    };
    const recallHistoryTool = defineTool({
        name: 'recall_history',
        description: 'Retrieve originals of pruned tool results by ENTITY LABEL: document:<path>, command:<family>, errorcode:<CODE>, scope:<dir>, tool:<registered-name>, attachment:image (items whose pruned result carried an image — recall gives the original text; re-view the image via read_image on the path shown in the text) (a bare name matches all facets except tool:; a shortened path suffix resolves uniquely or lists candidates). Multiple labels require ALL of them to match the same item — if nothing comes back, drop a label. Use view:"outline" for one metadata line per item (each carries the item\'s full-form labels), then item=<rootSeq> / offset=<chars> to fetch text. Returns verbatim originals under a per-call and per-turn character budget; cursor/epoch continue paging. item= only addresses items a previous reply surfaced; list_labels(category) discovers labels. To find content by literal substring (including condensed-away prose), use search_history(keyword=...) instead. Pruned results of the recall tools themselves are by default excluded from queries and vocabulary counts (they would shadow the originals); name a tool:recall_history / tool:list_labels / tool:search_history label to include those copies (audit).',
        parameters: {
            labels: { type: 'array', items: { type: 'string' }, description: 'one or more labels; ALL must match the same item (true intersection), verbatim from the vocabulary (e.g. ["document:c:/proj/a.ts","errorcode:ERESOLVE"])' },
            limit: { type: 'integer', description: 'optional maximum items to return (engine-configured default when omitted, cap 20)' },
            view: { type: 'string', description: 'optional result shape: "full" (default) = original texts; "outline" = one metadata line per item — start here for wide result sets' },
            order: { type: 'string', description: 'optional sort: "relevant" (default) | "fresh" (newest first) | "timeline" (oldest first, causal reading order)' },
            cursor: { type: 'integer', description: 'optional continuation cursor from a previous reply (must be paired with its epoch)' },
            epoch: { type: 'integer', description: 'optional ledger epoch from a previous reply; mismatch = the ledger changed, results are re-sorted from scratch and the reply says so' },
            item: { type: 'integer', description: 'optional single-item fetch: the item=<rootSeq> value from an earlier reply line; when set, labels/cursor/limit/order/view are ignored' },
            offset: { type: 'integer', description: 'optional character offset into that item (continuation after a truncation hint)' },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute: async (args, exec) => {
            const session = resolveSession(exec);
            if (session === null)
                return 'recall_history: no session bound (multi-session host: recall requires agent context; single-session hosts bind implicitly)';
            const st = host.stateOf(session);
            if (recallCallBlocked(st, session)) {
                return 'recall_history: per-turn call limit reached (' + RECALL_CALLS_PER_TURN_LIMIT
                    + ' calls). This is a loop guard, not a content limit — retrieved text is capped by a separate '
                    + 'character budget. Narrow the query or retry next turn.';
            }
            const a = (args ?? {});
            const ledger = factor.ledgerForRecall(session);
            const shadowed = host.shadowedSeqsOf(session);
            // ---- item 钻取路径（item 优先；labels/cursor/limit/order/view 忽略并明示，不隐式合并）。
            // 生死线（对抗审查 C 项）：item 必须 ∈ 被剪账本——否则 item 就是无标签限制的 seq
            // 召回通道，等于把已退役的 recall_pruned 假通道换个名字挂回来。 ----
            if (typeof a.item === 'number' && Number.isFinite(a.item)) {
                const seq = Math.trunc(a.item);
                if (!ledger.hasEntry(seq)) {
                    return 'recall_history: item=' + seq + ' is not in the pruned ledger (it may still be live in your visible context, or the value is stale). Only item= values printed by earlier recall replies are valid; find items with labels + view:"outline".';
                }
                const off = a.offset === undefined ? 0 : Math.trunc(a.offset);
                if (!Number.isFinite(a.offset ?? 0) || off < 0) {
                    return 'recall_history: offset must be a non-negative character offset (got ' + String(a.offset) + ').';
                }
                const ent = ledger.entryOf(seq);
                const raw = recallSourceText(session, seq);
                const state = nodeStateOf(session, seq, s => shadowed.has(s));
                pushBounded(st.recallCalls, { seq, hit: true, state }, host.telemetryCap);
                if (raw === null) {
                    return 'recall_history: item=' + seq + ' (this log event carries no model-visible text)';
                }
                if (off >= raw.text.length) {
                    return 'recall_history: item=' + seq + ' — offset ' + off + ' is past the end (' + raw.text.length + ' chars); no more content.';
                }
                // 装配目标 = min(perCallLimit, remaining)（审查 B 不变量 #1）；140 ≈ 续读 footer 保留位，
                // 还须扣 header/tag 自身——slice 预算 ≠ 全部 body 预算（否则外层钳位切进正文）。
                const info = recallBudgetState({ stateOf: s => host.stateOf(s), charsPerToken: host.charsPerToken }, session);
                const header = 'recall_history: item=' + seq + (off > 0 ? ' from offset=' + off : '') + ' (' + raw.text.length + ' chars total, labels/cursor/limit/order/view ignored in item mode)';
                const tag = '--- seq=' + seq + ' turn=' + (ent?.turn ?? 0) + ' state=' + state
                    + (ent ? ' tool=' + ent.tool + (ent.failed ? ' failed' : '') : '');
                const bodyBudget = Math.max(0, Math.min(info.perCallLimit, info.remaining) - 140 - header.length - tag.length - 1);
                const slice = raw.text.slice(off, off + bodyBudget);
                const lines = [header, tag + (raw.reconstructed ? ' [reconstructed: ' + (raw.note ?? '') + ']' : '') + '\n' + slice];
                // 续读提示走 footer（钳位外拼，预算紧时不被吃——沿用既有 footer 纪律）。
                const nextOff = off + slice.length;
                const footer = nextOff < raw.text.length
                    ? '\n[item continues: call recall_history with item=' + seq + ' offset=' + nextOff + ']'
                    : '';
                return host.budgetRecallText(session, lines.join('\n')) + footer;
            }
            const labels = resolveQueryLabels(ledger, a.labels);
            const wanted = labels.wanted;
            // KR1（design-tool-fact §11.4；2.1.0 D8′ 后 keyword 迁出至 search_history）：
            // 标签必给——不留"空查询=全表 dump"的口子。内容发现走 search_history。
            if (wanted.length === 0) {
                return 'recall_history: pass at least one label exactly as shown in the '
                    + 'vocabulary section (document:<path> / command:<family> / errorcode:<CODE> / scope:<dir> / tool:<name>); '
                    + 'call list_labels to see the full pruned vocabulary, or search_history(keyword=...) to discover by content.';
            }
            const { keys, unknown, ambiguous, remapped } = labels;
            // 缺省档 = 固化 DEFAULT_RECALL_LIMIT（原 recallLimit 旋钮已随 2.0.0 退役；
            // 5 = P2-1 已测口径逐字保持）；模型可显式传 limit，上限 20。
            const limit = Math.max(1, Math.min(20, a.limit ?? DEFAULT_RECALL_LIMIT));
            const view = a.view === 'outline' ? 'outline' : 'full';
            const order = a.order === 'fresh' || a.order === 'timeline' ? a.order : 'relevant';
            const q = ledger.queryPruned({ labels: [...keys], limit, order, cursor: a.cursor, epoch: a.epoch });
            if (q.rows.length === 0) {
                pushBounded(st.recallCalls, { seq: -1, hit: false }, host.telemetryCap);
                // 全部标签都解析成功仍空 ⇒ 是"无交集"而非"标签空想"——必须区分（审查 F.10），
                // 否则模型会反复重查同一对标签。
                const allResolved = unknown.length === 0 && ambiguous.length === 0 && wanted.length >= 2;
                const msg = 'recall_history: no pruned item matches ('
                    + [...wanted].join(', ') + ')'
                    + (unknown.length > 0 ? ' — labels not in the pruned ledger, ignored: ' + unknown.join(', ') : '')
                    + (ambiguous.length > 0 ? ' — ambiguous path suffix, not resolved: ' + ambiguous.join('; ') : '')
                    + (allResolved ? ' — labels exist but no pruned item carries all of them together; drop a label or check list_labels coverage' : '')
                    + '. The ledger holds ' + ledger.prunedCount + ' pruned item(s) total; '
                    + 'if the label came from memory rather than a stub/vocabulary line, call list_labels to see the real one.';
                // 空想 miss ⇒ miss 报文自带词表（一步纠错，VH 锁）；本支路全报文不经预算，
                // 词表段单独过 budgetRecallText（发现类同付费）；预算耗尽保持原报文。
                if (unknown.length > 0) {
                    const hint = vocabularyHintForMiss(ledger, unknown);
                    if (hint !== null && recallBudgetState({ stateOf: s => host.stateOf(s), charsPerToken: host.charsPerToken }, session).remaining > 0) {
                        return msg + '\n' + host.budgetRecallText(session, hint);
                    }
                }
                return msg;
            }
            const lines = [];
            lines.push((view === 'outline' ? 'recall_history outline: ' : 'recall_history: ') + q.rows.length + ' item(s) by '
                + [...(keys.size > 0 ? ['labels [' + [...keys].join(', ') + ']'] : [])].join(' + ')
                + ' (ledger holds ' + ledger.prunedCount + ')'
                + (view === 'outline' ? '; fetch text with item=<id>; discover by content with search_history' : ''));
            // 未命中的查询标签如实回显（不静默）：模型必须知道自己查询里哪半是空想。
            // 空想半配自带词表（VH 锁）——本支路尾段整体过一次 budgetRecallText，词表搭
            // 便车进 lines，**不得**再单独记账。
            if (unknown.length > 0) {
                lines.push('[labels not in the pruned ledger, ignored: ' + unknown.join(', ') + ']');
                const hint = vocabularyHintForMiss(ledger, unknown);
                if (hint !== null)
                    lines.push(hint);
            }
            // 后缀归一改写必须可见（模型学会下次用全形）；歧义候选如实列出。
            if (remapped.length > 0)
                lines.push('[label suffix-resolved: ' + remapped.join('; ') + ' — use the full form next time]');
            if (ambiguous.length > 0)
                lines.push('[ambiguous path suffix, not resolved: ' + ambiguous.join('; ') + ']');
            if (q.epochStale)
                lines.push('[warning: ledger epoch changed since your cursor — results re-sorted from scratch, continue with the cursor/epoch below]');
            if (view === 'outline') {
                // outline：每行只给确定性元数据。长度**现算**（rawEventText 实际可取回长度）——
                // 贴标期 sizeChars 有 32768 采样封顶（tag-extract），对大结果系统性低报（审查 D 项）。
                for (const row of q.rows) {
                    const raw = recallSourceText(session, row.rootSeq);
                    const len = raw === null ? 'no-text' : raw.text.length + ' chars';
                    const verdict = row.failed ? 'failed' : row.errorish ? 'error-sig' : 'ok';
                    const labelPart = row.hitLabels.length > 0 ? row.hitLabels.join(',') : ledger.labelKeysOf(row.rootSeq).join(',');
                    lines.push('item=' + row.rootSeq + ' · turn=' + row.turn + ' · ' + row.tool + ' ' + verdict
                        + ' · ' + len + ' · labels=' + labelPart);
                }
            }
            else {
                // 装配式 full（审查 B 项四不变量）：目标 = min(perCall, remaining)（#1）；
                // RESERVED 给全局 footer + 装配期提示留位，它们不得被外层钳位切头（#3）；
                // K 钳非负、首条装不下即停（#2/#4）；全文只过一次 budgetRecallText（#3）。
                const info = recallBudgetState({ stateOf: s => host.stateOf(s), charsPerToken: host.charsPerToken }, session);
                const allowed = Math.min(info.perCallLimit, info.remaining);
                const RESERVED = 300;
                const MARKER_ROOM = 150;
                let used = lines.reduce((n, l) => n + l.length + 1, 0);
                let rendered = 0;
                let cut = null;
                for (const row of q.rows) {
                    const raw = recallSourceText(session, row.rootSeq);
                    const state = nodeStateOf(session, row.rootSeq, s => shadowed.has(s));
                    pushBounded(st.recallCalls, { seq: row.rootSeq, hit: true, state }, host.telemetryCap);
                    const tag = '--- seq=' + row.rootSeq + ' turn=' + row.turn + ' state=' + state
                        + ' labels=' + (row.hitLabels.length > 0 ? row.hitLabels.join(',') : ledger.labelKeysOf(row.rootSeq).join(','))
                        + (raw?.reconstructed ? ' [reconstructed: ' + (raw.note ?? '') + ']' : '');
                    const block = raw === null
                        ? tag + ' (this log event carries no model-visible text)'
                        : tag + '\n' + raw.text;
                    if (raw === null) {
                        // 无正文小块：放得下就过，放不下停（无 offset 续读概念）。
                        if (used + block.length + 1 + RESERVED <= allowed) {
                            lines.push(block);
                            used += block.length + 1;
                            rendered += 1;
                            continue;
                        }
                        break;
                    }
                    const room = allowed - RESERVED - used - tag.length - 1 - MARKER_ROOM;
                    if (room >= raw.text.length) {
                        lines.push(block);
                        used += block.length + 1;
                        rendered += 1;
                        continue;
                    }
                    // 装不下：能装多少装多少（K 钳非负），留截断续读提示；一条都装不下就停。
                    const keep = raw === null ? 0 : Math.max(0, Math.min(raw.text.length, room));
                    if (raw !== null && keep > 0) {
                        lines.push(tag + '\n' + raw.text.slice(0, keep));
                        used += tag.length + 1 + keep;
                        cut = { seq: row.rootSeq, offset: keep };
                    }
                    break;
                }
                const skipped = q.rows.length - rendered - (cut !== null ? 1 : 0);
                if (cut !== null) {
                    lines.push('[item ' + cut.seq + ' truncated at ' + cut.offset + ' chars — re-call with item=' + cut.seq + ', offset=' + cut.offset + ' to continue]');
                }
                if (rendered === 0 && q.rows.length > 0) {
                    lines.push('[budget too small this call to show item bodies — use view:"outline" for metadata only, or retry next turn (budget resets each turn)]');
                }
                else if (skipped > 0) {
                    lines.push('[+' + skipped + ' more item(s) not shown — narrow labels, use view:"outline", or retry next turn]');
                }
            }
            // 续读提示**不随正文一起被预算截断**（budgetRecallText 从头部截）：正文单独过
            // 预算，footer 最后拼；否则预算紧时唯一的分页手段先被吃掉。
            const footer = q.nextCursor !== null
                ? '\n[more matches: call recall_history again with cursor=' + q.nextCursor + ' epoch=' + q.epoch + ']'
                : '';
            return host.budgetRecallText(session, lines.join('\n')) + footer;
        },
    });
    ctx.tools.register(recallHistoryTool);
    const listLabelsTool = defineTool({
        name: 'list_labels',
        description: 'List the label vocabulary derived from the pruned ledger: every document:<path> / command:<family> / errorcode:<CODE> / tool:<registered-name> / attachment:image (and scope:<path> on request) that covers pruned tool results, each with how many pruned items it covers, the last operation seen on it, and an error-signal count (a text signal, not a failure verdict). Use it when a needed label is not in the short vocabulary section or when recall_history found nothing (labels must be copied from here or from a stub, never guessed). category filters one facet (default: document+command+errorcode+tool; attachment is listed only when some pruned item carries it); each line is directly usable in recall_history.',
        parameters: {
            category: { type: 'string', description: 'optional facet filter: document | command | errorcode | tool | attachment | scope' },
            limit: { type: 'integer', description: 'optional maximum labels per category (default 30, cap 200)' },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        execute: async (args, exec) => {
            const session = resolveSession(exec);
            if (session === null)
                return 'list_labels: no session bound (multi-session host: recall requires agent context)';
            const st = host.stateOf(session);
            // 与 recall_history 共用**同一** per-turn 安全阀（文件头契约：两工具共享上限；
            // 否则字符预算耗尽后 list_labels 可无限空转）。
            if (recallCallBlocked(st, session)) {
                return 'list_labels: per-turn call limit reached (' + RECALL_CALLS_PER_TURN_LIMIT
                    + ' calls, shared with recall_history). This is a loop guard, not a content limit; retry next turn.';
            }
            const a = (args ?? {});
            let cats;
            if (a.category !== undefined && a.category.trim() !== '') {
                const c = a.category.trim();
                // scope 按需可见（2026-11-14 Kimi 方案 R2 收口）：查询侧早已放行
                // （FACET_PREFIXES / matchBySuffix / stubKey 都认 scope），词表侧补齐是对齐；
                // 缺省扫掠仍不含 scope（目录键量大价值低，进缺省扫掠会挤占 top-N）。
                if (!VOCAB_FACETS.includes(c) && c !== 'scope') {
                    return 'list_labels: unknown category "' + a.category + '" (valid: ' + VOCAB_FACETS.join(' | ') + ' | scope)';
                }
                cats = [c];
            }
            else
                cats = VOCAB_FACETS;
            const limit = Math.max(1, Math.min(200, a.limit ?? 30));
            const ledger = factor.ledgerForRecall(session);
            const lines = ['list_labels: vocabulary of the pruned ledger (' + ledger.prunedCount + ' pruned item(s))'];
            let rejected = 0;
            for (const facet of cats) {
                const v = ledger.vocabularyRows(facet, limit);
                rejected += v.rejected;
                if (v.rows.length === 0) {
                    // attachment 结构面**默认扫掠空表静默**（image-prune 设计稿 §11.2：有覆盖才
                    // 有意义，行关态默认输出字节零漂移）；显式 category=attachment 仍如实出空表行。
                    if (facet === 'attachment' && (a.category === undefined || a.category.trim() === ''))
                        continue;
                    lines.push(facet + ': no pruned item carries a ' + facet + ' label');
                    continue;
                }
                lines.push(facet + ' — ' + v.rows.length + ' label(s)' + (v.omitted > 0 ? ' (' + v.omitted + ' more, raise limit)' : '') + ':');
                for (const r of v.rows) {
                    // R4 紧版行内线索：last = 最后一条的 tool + 宿主结构化 verdict；
                    // err-sig 只计数（errorish 是文本信号，不当"调用失败"渲染）。
                    // tool 桶键名即工具名，lastTool 与键恒重复 ⇒ 去重（design-tool-facet P2）。
                    const errPart = r.errSigCount > 0 ? ' · err-sig ' + r.errSigCount + '/' + r.count : '';
                    lines.push('- ' + r.key + ' ×' + r.count + ' · ' + (facet === 'tool' ? '' : 'last: ' + r.lastTool + ' ')
                        + (r.lastFailed ? 'failed' : 'ok') + ' @t' + r.lastSeenTurn + errPart);
                }
            }
            // fail-closed 出口可见：被当前文法拒收的键留索引不进 prompt，但拒收本身必须可查。
            if (rejected > 0)
                lines.push('[rejected by current label grammar, kept in index but not listable: ' + rejected + ']');
            lines.push('Retrieve any of these with recall_history(["<key>"]).');
            // 发现类同付费（0-4 教训：免费列表会把预算挤占面变成发现面）。
            return host.budgetRecallText(session, lines.join('\n'));
        },
    });
    ctx.tools.register(listLabelsTool);
}
