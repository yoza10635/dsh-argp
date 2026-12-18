import { detectOpenTurn, rawEventText, resolveRootSeqs, sessionEvents } from "../log-access.js";
import { hasAttachmentBlocks, sessionCwdFromEvents, tagRsFromLog } from "./factor-atoms.js";
import { isRecallTool } from "./recall-tools.js";
import { isWorkingSetTool } from "./working-set-tools.js";
import { isLogPathRead } from "./slim-logpath.js";
import { selectSlimCandidates } from "./in-place-slim.js";
import { emitSlimTxPlan } from "./slim-emit.js";
/**
 * 落地精简（arrived 态；调用方 = argp-engine pre-step，钩位 = bindSession/
 * skipPresets 之后的破坏性路径侧）。契约全文见 in-place-slim.ts 文件头，
 * 时机语义单态（随剪对照案已退役）：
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
export function slimArrivalsPlan(host, session) {
    if (host.cfg.slimMode !== 'arrived')
        return;
    const st = host.stateOf(session);
    const openTurn = detectOpenTurn(session);
    if (openTurn === null || openTurn < 0) {
        // pre-step 时点理论上恒有开轮；防御门兜底——轮间隙/畸形轮无合法表达。
        host.host.log.info('[argp-slim/arrived] 轮间隙/畸形轮 ⇒ 非 append tool/result 无合法表达，本步跳过落地瘦身');
        return;
    }
    if (st.arrivedUpToSeq < 0) {
        st.arrivedUpToSeq = session.seq;
        return;
    }
    const from = st.arrivedUpToSeq;
    if (session.seq <= from)
        return;
    const events = sessionEvents(session);
    const shadowed = host.shadowedSeqs(session);
    // 结构初筛（pre-step 热路径成本）：便宜判据先过一遍，一个候选都没有就不触发
    // tagRsFromLog 全量重贴标。
    const raw = [];
    for (let s = from + 1; s <= session.seq; s++) {
        const ev = events[s];
        if (ev === undefined || ev.type !== 'tool/result' || ev.data === undefined)
            continue;
        if (st.slimmedSeqs.has(s) || shadowed.has(s))
            continue;
        if (!resolveRootSeqs(events, s).includes(s))
            continue;
        if (hasAttachmentBlocks(ev.data))
            continue;
        const textRaw = rawEventText(session, s);
        if (textRaw === null)
            continue;
        const turnRaw = ev.data['turn'];
        raw.push({ seq: s, turn: typeof turnRaw === 'number' ? turnRaw : openTurn, text: textRaw.text });
    }
    st.arrivedUpToSeq = session.seq;
    if (raw.length === 0)
        return;
    // 懒贴标：候选存在才付一次全量重贴（与 observe 同函数同参 ⇒ 标签逐字节一致）。
    const cwd = session.header?.cwd
        ?? sessionCwdFromEvents(events);
    const tagsBySeq = tagRsFromLog(events, cwd, seq => resolveRootSeqs(events, seq));
    const cands = [];
    for (const c of raw) {
        const input = tagsBySeq.get(c.seq);
        if (input === undefined)
            continue;
        // 落地层豁免：召回族（反递归）+ 工作集族（操作数保真——pre-step 即桩会让模型
        // 从未见过刚读到的内容；其截断时机归墙，slimWall 补位）+ 附件。工作集族的
        // **路径例外**：日志形 read（slim-logpath.ts 闸）不属操作数，随档案族落地即剪。
        if (isRecallTool(input.tool) || (isWorkingSetTool(input.tool) && !isLogPathRead(input.tool, input.tags.files)) || input.hasAttachment === true)
            continue;
        cands.push({ seq: c.seq, turn: c.turn, tool: input.tool, text: c.text });
    }
    const selection = selectSlimCandidates(cands);
    if (selection.length === 0)
        return;
    emitSlimTxPlan(host, session, selection, tagsBySeq, openTurn);
}
