/**
 * ARGP 预算/度量模块：比例预算纯函数（scaleBudgets）+ token-meter 获取
 * （acquireTokenMeter）+ surface 可见字符（visibleChars）+ 预算解析
 * （resolveScaledBudgets）+ token 测量（measureTokens）。
 * scaleBudgets / visibleChars / acquireTokenMeter 为纯函数（无 host）。
 *
 * 循环 import 规避：本模块**不** import hub 运行时。需要读/写引擎可变字段的函数
 * （resolveScaledBudgets / measureTokens）接收窄接口 {@link BudgetHost} 而非具体
 * class；hub 的 class 以 `this as unknown as BudgetHost` 传入（编译期断言，运行时
 * 即真实实例，私有字段经 host 类型可读写/重赋值）。依赖方向：hub → budget（单向）。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import type { CompactionAgentContext } from '@deepseek-ai/dsh-compaction';
/** 比例预算纯函数：window = ctx × windowRatio；retain = window × retainRatio（缺省回退）。导出供测试。 */
export declare function scaleBudgets(contextWindow: number | undefined, opts: {
    windowRatio?: number;
    retainRatio?: number;
    explicitWindow?: number;
    explicitRetain?: number;
    fallbackWindow?: number;
    fallbackRetain?: number;
    reserveTokens?: number;
}): {
    windowTokens: number;
    retainTokens: number;
};
/**
 * retain 绝对上界：`min(目标, windowTokens − reserve − headroom)`。
 *
 * 病灶：retain 一直只是**比例目标**（windowTokens × retainRatio），与"塞进真实窗口还剩
 * 多少余量"无关——窗口小 / reserve 大 / 输出预算（maxTokens）大的部署上，按 0.2 比例
 * 保留的量可能根本放不进窗口（Qwen 实测 82% 压缩率失真的根因之一：压完了仍然超）。
 * headroom 固定取 windowTokens 的 10%（输出与组装误差的安全垫；宿主 compaction-basic
 * 同式：retain ≤ context − maxTokens − reserve）。floor 0：极端小窗口时上界可为负，
 * 调用方按 ≤0 视为"无保留空间"处理（图剪降级链会自然走 force/fail）。
 */
export declare function capRetain(retainTokens: number, windowTokens: number, reserveTokens: number): number;
/** dsh token-meter 服务的最小结构（measure 返回 total/surface token）。 */
export interface TokenMeter {
    measure(session: Session): {
        totalTokens: number;
        surfaceTokens: number;
    };
}
/**
 * 从 ctx 获取 dsh token-meter 服务（构造期；缺失时 undefined）。
 * 原 constructor 内联 try/catch 段提升为纯函数：tokenMeter 不作为 required inject
 * （避免测试/最小化组合缺少该服务时构造失败），运行时尝试从 ctx 获取；真会话中
 * dsh-token-meter 已挂载即可使用。
 */
export declare function acquireTokenMeter(ctx: Context): TokenMeter | undefined;
/** surface 可见字符总量（与 spike 4 同基准）。原 class 私有方法，纯函数（无 this）。 */
export declare function visibleChars(session: Session): number;
/**
 * surface 可见字符统计对（Issue5）：total + 白名单 CJK 计数。
 * 加权 token 估算的 surface 侧入口；与 visibleChars 同遍历形状（单趟）。
 */
export declare function visibleCharStats(session: Session): {
    chars: number;
    cjk: number;
};
/**
 * live surface 样本混合密度（Issue5）：token→chars 反向换算用
 * （deficit→chars、recall 预算、浓缩闸一容量线）。混合密度 = chars/estTokens，
 * 非 CJK-only 样本精确回 3.5（等价锁）；空 surface 回退常数密度。
 */
export declare function liveBlendCharsPerToken(session: Session, fallback: number): number;
/**
 * 预算/度量模块函数访问引擎状态所需的窄接口。
 * 仅列出 resolveScaledBudgets / measureTokens 实际读写的字段；
 * hub 的 ArgpEngine 以 `this as unknown as BudgetHost` 满足它。
 * windowRatio/retainRatio/charsPerToken 在 class 上是 getter——经 host 读取时
 * getter 以真实实例为 this 调用，语义与 this.windowRatio 完全一致。
 */
export interface BudgetHost {
    explicitWindowTokens: boolean;
    windowTokens: number;
    explicitRetainTokens: boolean;
    retainTokens: number;
    reserveTokens: number;
    declaredContextWindows: WeakMap<Session, number>;
    /** §A observedCap：从数字型 400 学到的真实上限（未学到 ⇒ undefined，不封顶）。 */
    observedContextWindow?: (session: Session) => number | undefined;
    log: {
        info: (msg: string) => void;
        warn: (msg: string) => void;
        error: (msg: string) => void;
    };
    windowRatio: number;
    retainRatio: number;
    /** 会话分桶访问（D2，beta.1 评审）：resolvedWindowTokens / usage 锚点都落到
     *  **调用方会话**的桶——await 探测窗口内焦点桶可能已被其他会话换装，经 host 字段
     *  读/写会串台（/argp 曾用焦点锚点测非焦点会话）。 */
    stateOf: (session: Session) => {
        resolvedWindowTokens: number;
        lastRealAnchorSeq: number;
        lastRealPromptTokens: number;
        lastRealOutTokens: number;
    };
    charsPerToken: number;
    tokenMeter: TokenMeter | undefined;
    tokenMeterFn?: (session: Session) => {
        contextTokens: number;
        surfaceTokens: number;
    };
    ctx: Context;
}
/**
 * 预算解析：显式配置用显式值；否则从适配器声明的 contextWindow 按比例推导——
 *  windowTokens = contextWindow × windowRatio（默认 0.8），retainTokens = windowTokens × retainRatio（默认 0.2）。
 *  上下文容量由其他插件（模型适配器声明）决定，本引擎不硬编码。
 *  解析顺序：1) session.requestContext()（request/context 事件，真会话最可靠）；
 *           2) llm.resolveModelInfo(provider, model)；3) 静态默认值。
 *
 * 原 class 私有方法；this.x → host.x（resolvedWindowTokens 经 host 重赋值落到真实字段）。
 */
export declare function resolveScaledBudgets(host: BudgetHost, agent: CompactionAgentContext): Promise<{
    windowTokens: number;
    retainTokens: number;
    declaredKnown: boolean;
}>;
/** 测量当前上下文 token。优先「真实 usage 锚点 + 增量估算」（2026-08-23，
 *  替代 tokenMeter chars/4 低估导致的迟触发/窗口保护失效）；无锚点才回退
 *  dsh tokenMeter / 配置函数 / 字符估算。source 标注估计来源（2026-08-29：
 *  压力日志与实验审计需要区分 anchored 真值路径与启发式回退路径）。
 *  `extraTokens`：本步**已 claim 但尚未落盘**的 user 消息估值。轮初它既不在
 *  surface 里、也不在锚点覆盖范围内，漏掉就等于漏算"这一轮的启动量"——而用户恰恰
 *  常在轮初粘贴大段文本，旧实现轮初估值偏低就是漏了这块。
 *
 * 原 class 私有方法；this.x → host.x。
 *
 * `legacyPlain=true`（ADV-1 裁定 2026-11-17）：估算分量冻结在 1.x 朴素密度
 * （chars/host.charsPerToken，Issue5 加权不生效）——**仅供 ARGP_FACTOR_PRESSURE=1
 * 逃生口**维持「旧世界字节级复现」契约；正常链恒传 false，usage 真值锚点分量两种模式
 * 下都零动。
 */
export declare function measureTokens(host: BudgetHost, session: Session, extraTokens?: number, legacyPlain?: boolean): {
    contextTokens: number;
    surfaceTokens: number;
    source: 'anchored' | 'tokenMeter' | 'config' | 'chars';
};
