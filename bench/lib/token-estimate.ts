/**
 * 套件内容真实 token 密度标定（2026-11-28 第四次标定：受控探针 + 混合比加权）。
 *
 * 估算算法 = ZCode compact 的除数形（apps/zcode-cli core/compact/manual.ts）：
 *   Math.ceil(chars / ESTIMATED_TOKEN_CHAR_DIVISOR)
 * 除数是**模型 + 内容混合**的属性——ZCode 缺省 4（≈0.25 tok/char，英文偏置）对本模型
 * 低估压力 2.6×；本模块按受控标定给出本模型 + 套件混合的除数。
 *
 * 受控标定（2026-11-28，端点直测；内容逐字取自重冒烟事件流，与真实请求零漂移）：
 *  - 1049 行日志体（87,818 chars）→ 0.5994 tok/char（prompt_tokens=52,761）
 *  - 1180 行配置体（24,841 chars）→ 0.7804 tok/char（19,506）
 *  - CJK 混合文本（8,048 chars）→ 0.6812 tok/char（5,602）
 * 全局除数按套件真实内容混合比加权（C 臂两题事件流逐类字符统计：
 * 日志 67.9% / 配置 25.2% / CJK 6.9%）⇒ **0.6506 tok/char ⇒ 除数 1.5371**。
 * 单一除数对单条文本有类型内误差（日志 +8.4%、配置 −16.7%），混合比下总量无偏——
 * 与 ZCode 单除数方案同一取舍。
 *
 * 旧标定史（三代，均已被本标定取代）：
 *  - chars/3.5（bench 估算器初版）与 chars/4（TokenMeter 名义单位）——名义单位，真实
 *    压力差 ~2×，128K 档真实 prompt 顶到模型硬上限（§8-11）；
 *  - 0.5245 tok/char（T12 前缀重放实测 499,340 chars ↔ 261,956 tok）——分子把累计事件
 *    字符（含被替换内容）当成面字符，密度低估 1.24×（受控探针 + 混合加权实测推翻）。
 *
 * bench 内单位语义（§8-13①）：dsh-token-meter 的 measure(session, header) 返回真实
 * usage 锚 + meter 价增量（非纯 chars/4）⇒ B/C 阈值直接用真实 token 值；本模块只服务
 * 估算面（B 驱逐量 / 脚本化 usage / 窗口仿真预估）。
 */

/** 套件内容混合密度的端点受控实测值（tok/char）。 */
export const REAL_TOKENS_PER_CHAR = 0.6506

/** 估算除数（chars/token）：Math.ceil(chars / ESTIMATED_TOKEN_CHAR_DIVISOR)。 */
export const ESTIMATED_TOKEN_CHAR_DIVISOR = 1 / REAL_TOKENS_PER_CHAR

/** TokenMeter 计量单位（chars/4）到真实 token 的换算因子：real ≈ meter × 2.6024。
 *  用于 retain 的 real→meter 换算（Basic selectCompactableRange 逐节点累计的是
 *  meter 价节点）。 */
export const METER_TO_REAL = REAL_TOKENS_PER_CHAR * 4

/** D 出口闸旋钮（用户裁定 2026-11-28）：**1.0 = 撞墙线**。剪枝压缩的系统性优势正在于
 *  上下文利用率——D 的确定性剪枝零 LLM 输出，可以贴着声明窗触发；B/C 的摘要必须预留
 *  摘要输出预算（触发点 <1）。**线的 asymmetry 是被测设计组成，不是要消除的混杂**：
 *  利用率差 = 确定性出口闸主张的可测量落点。 */
export const D_EGRESS_THRESHOLD = 1.0

/** B/C 触发线的摘要输出预留（用户裁定 2026-11-28）：线 = W − summaryOut(W)，预留公式
 *  与 Basic 摘要输出预算同源（max(1024, min(20480, 0.2W−512))）——摘要请求
 *  （span+instruction+output）必须在声明窗内装得下。256K 档该预留恰使 span+output
 *  = 模型上限（此前记 N/A 的 C/C+ 256K 可行性由此恢复）。 */
export function summaryOutputReserve(windowTokens: number): number {
  return Math.max(1024, Math.min(20480, Math.round(0.2 * windowTokens - 512)))
}

/** 真实 token 估算（套件内容混合密度；ZCode 除数形，线性于字符数）。 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / ESTIMATED_TOKEN_CHAR_DIVISOR)
}
