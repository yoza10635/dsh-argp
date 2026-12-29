import { measureTokens, capRetain } from './budget.js';
import { sessionEvents } from './log-access.js';
import { DEFAULT_WINDOW_TOKENS } from './constants.js';
import { resolveUiLocale } from './ui-locale.js';
import { classifyCacheSample, isLowCacheHit } from './cache-audit.js';
import { formatThresholdRule } from './model-threshold.js';
/**
 * 状态行首展示的版本号。**必须与 `package.json` 的 `version` 一致**——
 * `scripts/prerelease-check.mjs` 有断言守着（发版时忘改会直接卡住发布）。
 */
export const ARGP_STATUS_VERSION = '2.8.0';
/** 命令名（不带斜杠）。UI 发现列表按此展示。 */
export const ARGP_COMMAND_NAME = 'argp';
/** 命令描述（发现 UI 的一行说明）。 */
export const ARGP_COMMAND_DESCRIPTION = 'Show ARGP context-compression status for this session (read-only)';
/**
 * 注册 `/argp`（幂等、可降级）。
 *
 * 与 `registerSettings` 同构：嵌套 inject 拿到 commands 服务后才注册，注册动作
 * 包在 `ctx.effect` 里（返回的 disposer 在插件卸载/重挂载时自动注销命令）。
 */
export function registerArgpCommand(ctx, host) {
    ctx.inject(['commands'], (scopedCtx) => {
        const registry = scopedCtx.commands;
        if (registry === undefined || typeof registry.register !== 'function')
            return;
        scopedCtx.effect(() => registry.register({
            name: ARGP_COMMAND_NAME,
            // 发现列表的一行说明在**注册期**定格（注册是 boot 期一次性动作，不随语言切换
            // 重放）；状态卡正文则每次调用现取语言（见 renderArgpStatus）。
            description: ARGP_COMMAND_DESCRIPTION,
            input: { hint: '(no arguments)' },
            // 无参数命令：`rawInput` 不落 `command/run`，避免日志里堆空串。
            recordInput: false,
            handler: (invocation) => renderArgpStatus(host, invocation, resolveUiLocale(ctx)),
        }));
    });
}
/** token 数的人读格式：>=1000 显示 `xx.xk`，否则原样。 */
function fmtTokens(tokens) {
    if (!Number.isFinite(tokens))
        return '?';
    if (Math.abs(tokens) >= 1000)
        return (tokens / 1000).toFixed(1) + 'k';
    return String(Math.round(tokens));
}
/** 百分比（0 调用时返回 `n/a` 而不是 0%，避免"零命中"与"没调用"混为一谈）。 */
function fmtPct(hit, total) {
    if (total === 0)
        return 'n/a';
    return Math.round((hit / total) * 100) + '%';
}
/** 事务 id 短形态：状态卡只给可对账的后缀（完整 id 在日志与 /argp 之外的可观测面）。 */
function shortTx(id) {
    if (id === null)
        return '';
    return ' [tx ' + (id.length > 12 ? '…' + id.slice(-8) : id) + ']';
}
const enCopy = {
    head: (version, engine) => 'ARGP ' + version + ' · engine: ' + engine,
    preset: (preset, skipped) => ' · preset: ' + preset + (skipped ? ' (ARGP inactive — in skipPresets)' : ''),
    capNote: from => ' (capped from ' + from + ')',
    budgetNoSession: (trigger, retain, capNote) => 'budget: trigger ' + trigger + ' / retain ' + retain + capNote + ' · no session bound yet',
    budgetNow: (trigger, retain, capNote, now, source) => 'budget: trigger ' + trigger + ' / retain ' + retain + capNote
        + ' · now ' + now + ' (source=' + source + ')',
    prunesNone: () => 'prunes: 0 (no compaction yet)',
    prunesRebuild: logStarts => 'prunes: 0 in this process · log has ' + logStarts + ' transaction(s) (ledger rebuild pending)',
    prunesLedger: (count, ranges, items, before, after, forced, index) => 'prunes: ' + count
        + ' · last ' + ranges + ' ranges / ' + items + ' items / ' + before + '→' + after + forced
        + ' · pruned index ' + index,
    forced: () => ' (forced)',
    audit: (count, latest) => 'audit: ' + count + ' warning(s) · latest: ' + latest,
    recall: (calls, hits, pct) => 'recall: ' + calls + ' calls · ' + hits + ' hits (' + pct + ') [this process]',
    cacheHeader: () => 'cache (provider usage; per-request prefix reuse):',
    cacheRow: (turn, step, prompt, cached, hit, tag) => '  · turn ' + turn + ' step ' + step
        + ' · prompt ' + prompt + ' / cached ' + cached + ' (' + hit + ')' + (tag === '' ? '' : ' · ' + tag),
    cacheSummary: (refills, repeats) => 'post-compaction: ' + refills + ' refill(s) · '
        + repeats + ' repeat miss(es) [this process]',
    cacheNone: () => 'cache: no model request observed yet',
    b6Risk: (nonPrunable, pct, line) => '⚠ B-6 blind zone: non-prunable live ≈ ' + nonPrunable
        + ' tok (' + pct + '% of declared window, risk line ' + line + ') — after pruning everything prunable the request still nears the window;'
        + ' the host assembler truncates oldest live nodes silently (README known limitations) [approximate]',
    world: (facts, overrides) => 'world: ' + facts + (overrides === '' ? '' : ' · env ' + overrides),
    egressThreshold: (model, rule, ratio, window, line) => 'egress: model=' + model + ', rule=' + rule
        + ', ratio=' + ratio + ', window=' + window + ', line=' + line,
};
const zhCopy = {
    head: (version, engine) => 'ARGP ' + version + ' · 引擎 ' + engine,
    preset: (preset, skipped) => ' · 预设 ' + preset + (skipped ? '（ARGP 未生效——在 skipPresets 中）' : ''),
    capNote: from => '（自 ' + from + ' 截断）',
    budgetNoSession: (trigger, retain, capNote) => '预算：触发 ' + trigger + ' / 保留 ' + retain + capNote + ' · 尚未绑定会话',
    budgetNow: (trigger, retain, capNote, now, source) => '预算：触发 ' + trigger + ' / 保留 ' + retain + capNote
        + ' · 当前 ' + now + '（source=' + source + '）',
    prunesNone: () => '剪枝：0（尚无压缩）',
    prunesRebuild: logStarts => '剪枝：本进程 0 · 日志有 ' + logStarts + ' 笔事务（台账重建中）',
    prunesLedger: (count, ranges, items, before, after, forced, index) => '剪枝：' + count
        + ' · 末次 ' + ranges + ' 区间 / ' + items + ' 项 / ' + before + '→' + after + forced
        + ' · 剪除索引 ' + index,
    forced: () => '（强制）',
    audit: (count, latest) => '审计：' + count + ' 条警告 · 最近：' + latest,
    recall: (calls, hits, pct) => '召回：' + calls + ' 次调用 · ' + hits + ' 次命中（' + pct + '）[本进程]',
    cacheHeader: () => '缓存（provider usage；逐请求前缀复用）：',
    cacheRow: (turn, step, prompt, cached, hit, tag) => '  · 轮 ' + turn + ' 步 ' + step
        + ' · prompt ' + prompt + ' / cached ' + cached + '（' + hit + '）' + (tag === '' ? '' : ' · ' + tag),
    cacheSummary: (refills, repeats) => '压缩后：保留段重灌 ' + refills + ' 次 · 续作仍失配 '
        + repeats + ' 次 [本进程]',
    cacheNone: () => '缓存：尚未观测到模型请求',
    b6Risk: (nonPrunable, pct, line) => '⚠ B-6 盲区风险：不可剪 live ≈ ' + nonPrunable + ' tok（占声明窗 ' + pct
        + '%，风险线 ' + line + '）——可剪面全剪后请求仍逼近声明窗，宿主会把输出预算钳到「窗 − prompt」（轮次趋零空转；严格端点则 400 拒收），非无痕截断（2026-11-19 勘误）；出口闸接管下缺省已开，可设「压缩阈值」前移触发（README 已知限制）[近似]',
    world: (facts, overrides) => '世界：' + facts + (overrides === '' ? '' : ' · env ' + overrides),
    egressThreshold: (model, rule, ratio, window, line) => '出口闸：model=' + model + ', rule=' + rule
        + ', ratio=' + ratio + ', window=' + window + ', line=' + line,
};
/**
 * 渲染状态文本（分段详单）。纯函数，除 `measureTokens` 的读操作外无副作用。
 *
 * 段数自适应：无意义的段整段省略，宁可少一行也不输出恒为 0 的噪声。
 *
 * 多语言：`locale` 由注册侧每次调用经 `resolveUiLocale` 现取
 * （settings `locale.preference`，缺省/异常回退英文）——设置页切语言后下一条
 * /argp 即生效。缺省 'en' 保持既有测试与直接调用方的输出逐字节不变。
 */
export function renderArgpStatus(host, invocation, locale = 'en') {
    const T = locale === 'zh' ? zhCopy : enCopy;
    const session = invocation.agent?.session ?? host.session;
    const lines = [];
    const st = session !== null && session !== undefined ? host.stateOf(session) : null;
    // 段 1：身份 + 引擎形态 + preset 生效性（2.0 = factor-only，无第二形态可报）
    let head = T.head(ARGP_STATUS_VERSION, 'factor');
    if (session !== null && session !== undefined) {
        const preset = host.activePresetOf(session);
        const skipped = preset !== undefined && preset !== null && host.skipPresets.includes(preset);
        head += T.preset(preset ?? 'unknown', skipped);
    }
    lines.push(head);
    // 段 1.5（A2）：世界指纹——env 派生档 + 生效时机（@boot=构造快照，改 env 须重挂；
    // @live=每请求活读）+ 显式 env 回显。排障时先看这一行，不再猜当前跑的是哪个世界。
    const world = host.worldFingerprint?.();
    if (world !== undefined) {
        const facts = world.facts.map(f => f.name + '=' + f.value + '@' + f.timing).join(' ');
        lines.push(T.world(facts, world.overrides.map(o => o.key + '=' + o.value).join(' ')));
    }
    // 段 2：预算 + 当前占用（D2 桶化：trigger 读**发起命令的会话**的桶，不再读焦点/共享字段；
    // retain 口径与 budget.scaleBudgets 同源：显式值走 capRetain 绝对上界（截断时标注），比例值 =
    // trigger × retainRatio（窗口基数）。2026-12-11 注释纠偏批：旧「批次 3-2」句的 visible 基数已随
    // 引擎改造失效——现状即窗口基数，旧句与代码反向）
    const trigger = host.explicitWindowTokens
        ? host.windowTokens
        : (st !== null ? st.resolvedWindowTokens : DEFAULT_WINDOW_TOKENS);
    // 与 budget.scaleBudgets 同口径：retain = trigger × retainRatio（比例值），显式值走
    // capRetain 绝对上界（小 surface 会话的 retain 不因基数取法被低报一个数量级）。
    let retain;
    let capNote = '';
    if (host.explicitRetainTokens) {
        retain = capRetain(host.retainTokens, trigger, host.reserveTokens);
        if (retain < host.retainTokens)
            capNote = T.capNote(fmtTokens(host.retainTokens));
    }
    else {
        retain = Math.floor(trigger * host.retainRatio);
    }
    if (session === null || session === undefined) {
        lines.push(T.budgetNoSession(fmtTokens(trigger), fmtTokens(retain), capNote));
    }
    else {
        const m = measureTokens(host, session);
        lines.push(T.budgetNow(fmtTokens(trigger), fmtTokens(retain), capNote, fmtTokens(m.contextTokens), m.source));
    }
    // 段 2.2（Issue #10）：按模型出口闸阈值摘要——显示本次命中的模型、规则、比例、有效窗与 line，
    // 便于用户确认规则命中与切模型后的实时生效；无模型/无规则/无窗的空会话省略不刷屏。
    if (session !== null && session !== undefined && host.egressThresholdSummary !== undefined) {
        const agentLike = invocation.agent;
        const eg = host.egressThresholdSummary(session, agentLike);
        if (eg !== null) {
            const ratioText = !eg.enabled
                ? 'off'
                : eg.lineRatio !== null
                    ? String(eg.lineRatio)
                    : '0 (' + eg.lineMode + ')';
            const winText = eg.windowTokens > 0 ? fmtTokens(eg.windowTokens) : 'unknown';
            const lineText = !eg.enabled
                ? 'off'
                : eg.lineTokens !== null && eg.lineTokens > 0
                    ? fmtTokens(eg.lineTokens)
                    : 'n/a';
            lines.push(T.egressThreshold(eg.modelKey ?? 'unknown', formatThresholdRule(eg), ratioText, winText, lineText));
        }
    }
    // 段 2.5（Issue4）：B-6 盲区风险行——仅触发时显示（不可剪 live ≥ windowRatio×声明窗，
    // 判定与会话读数全在引擎 b6RiskSummary：只读、近似诊断，卡面不写任何状态）。
    if (session !== null && session !== undefined && host.b6RiskSummary !== undefined) {
        const risk = host.b6RiskSummary(session);
        if (risk.warn) {
            lines.push(T.b6Risk(fmtTokens(risk.nonPrunableTokens), String(risk.ratioPct), fmtTokens(Math.round(risk.declaredWindow * host.windowRatio))));
        }
    }
    // 段 3：剪枝台账（**会话桶**；批次 3-2：records 为进程内遥测——重启后由账本重建恢复，
    // 重建未及/失败时不再伪造 0，改报日志真值；auditWarnings 一并露出）
    const records = st?.records ?? [];
    const logStarts = session !== null && session !== undefined
        ? sessionEvents(session).filter(e => e.type === 'compaction/start').length
        : 0;
    if (records.length === 0) {
        lines.push(logStarts > 0 ? T.prunesRebuild(logStarts) : T.prunesNone());
    }
    else {
        const last = records[records.length - 1];
        if (last !== undefined) {
            // Issue5：历史事务字符数→token 的换算按 live 面样本混合密度（记录只存字符数，
            // 密度取当前 live 面=近似口径）；非 CJK 会话/无采样宿主精确回 charsPerToken（等价）。
            const cpt = session !== null && session !== undefined && host.liveCharsPerToken !== undefined
                ? host.liveCharsPerToken(session)
                : host.charsPerToken;
            const beforeTok = Math.round(last.charsBefore / cpt);
            const afterTok = Math.round(last.charsAfter / cpt);
            lines.push(T.prunesLedger(records.length, last.intervals.length, last.shadowedSeqs.length, fmtTokens(beforeTok), fmtTokens(afterTok), last.forced ? T.forced() : '', st?.prunedNodeTotal ?? 0));
        }
    }
    if (st !== null && st.auditWarnings.length > 0) {
        const latest = st.auditWarnings[st.auditWarnings.length - 1] ?? '';
        lines.push(T.audit(st.auditWarnings.length, latest.length > 120 ? latest.slice(0, 120) + '…' : latest));
    }
    // 段 4：召回命中（批次 3-2：会话桶 + 进程内口径标注——重启归零不是会话真值）
    const recallCalls = st?.recallCalls ?? [];
    const calls = recallCalls.length;
    const hits = recallCalls.reduce((n, r) => n + (r.hit ? 1 : 0), 0);
    lines.push(T.recall(calls, hits, fmtPct(hits, calls)));
    // 段 5：每请求缓存审计（2.2.3）——provider usage 的直接读数，替代"首字延迟反推"。
    // 只展示最近 3 条：足够看出「压缩后首请求重灌→续作恢复命中」的形状，也不刷屏。
    const samples = st?.cacheSamples ?? [];
    if (samples.length === 0) {
        lines.push(T.cacheNone());
    }
    else {
        lines.push(T.cacheHeader());
        for (const s of samples.slice(-3)) {
            const verdict = classifyCacheSample(s);
            // 小 prompt 的低命中不算失配：缓存按块命中（实测 2048 一块），块粒度未达时
            // 结构上不可能报缓存——标记与计数同用一道门，避免卡面自己骗自己。
            const actionable = isLowCacheHit(s);
            let tag = '';
            if (verdict === 'post-compaction-refill' && actionable)
                tag = 'refill' + shortTx(s.compactionId);
            else if (verdict === 'unexpected-refill' && actionable)
                tag = 'repeat-miss' + shortTx(s.compactionId);
            else if (verdict === 'post-compaction-cached')
                tag = 'cached' + shortTx(s.compactionId);
            lines.push(T.cacheRow(s.turn === null ? '?' : String(s.turn), s.step === null ? '?' : String(s.step), fmtTokens(s.promptTokens), fmtTokens(s.cachedTokens), Math.round(s.hitRatio * 100) + '%', tag));
        }
        let refills = 0;
        let repeats = 0;
        for (const s of samples) {
            if (!isLowCacheHit(s))
                continue;
            const verdict = classifyCacheSample(s);
            if (verdict === 'post-compaction-refill')
                refills += 1;
            else if (verdict === 'unexpected-refill')
                repeats += 1;
        }
        lines.push(T.cacheSummary(refills, repeats));
    }
    return { kind: 'success', text: lines.join('\n') };
}
