/**
 * 竞品臂运行时包的类型垫片。三个 npm 包不携带可供本仓 tsc 消费的类型面
 * （weave 无 types 字段；live-compact / billion-context-dsh 的 peer 声明针对
 * dsh 0.1.x，本仓 0.2.2-rc.1 上以 legacy 安装运行）。垫片只收窄到 arms.ts
 * 实际触达的构造入口，真实形状由 runtime 决定——冒烟通过即接受。
 */
declare module 'dsh-compaction-weave' {
  /** 默认导出 = 配置改写 gate（生产形态：重写官方 compaction-basic 行到引擎入口），
   *  bench 不用；bench 挂 './engine' 子路径的引擎入口。 */
  const entry: unknown
  export default entry
}
declare module 'dsh-compaction-weave/engine' {
  /** 引擎入口 { name: 'compaction-weave-engine', inject: ['llm','tokenMeter','sessions'],
   *  apply }：apply 内造 WeaveCompactionEngine 并 ctx.provide('compaction')，
   *  history_list/history_read/context_compact 经 ctx.inject(['tools']) 自注册。 */
  const entry: unknown
  export default entry
}
declare module 'dsh-live-compact' {
  /** 入口类（shell.js）：构造内解析配置、接管 compaction 槽位；构造失败时按
   *  SPINE_STOCK_FAIL 语义回退——bench 恒置 1 禁回退（污染臂）。 */
  const LiveCompactEntry: unknown
  export default LiveCompactEntry
}
declare module 'billion-context-dsh' {
  /** AcpCompactionEngine（CompactionEngine 子类）：模型驱动 ACP，四工具与系统提示
   *  section 由引擎自行注册。peer 声明针对 dsh-compaction 0.1.x，本仓 legacy 运行。 */
  const AcpCompactionEngine: unknown
  export default AcpCompactionEngine
}
