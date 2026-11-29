/**
 * evidence-chain 任务族：τ 风格合成域的参数化任务生成器。
 *
 * 每题四形结构（预注册口径）：
 *  - 正文针 ≥3（T1 段落中段 ×2、T5 ×1）——P1 探针问其值；
 *  - 受保护针 ≥3（T2 日志错误码、T3/T11 配置值）+ 诱饵针 5（T4 v1 被取代、T8/T9 v2、
 *    T3/T11 附带键）——诱饵绝不探针；错误码形针值（v1）**不作探针**（会进 D 词表
 *    目录、探针时刻面可见——盲评 P0-1），保留作承重/驱逐经济学与 S2 grep 活性测试；
 *  - 约束针 ×1（T1 中段，副作用判分：所有 write_config 后的文件必须保留 fallback_url）；
 *  - 自生证据针 ×1（T6 读 → T7 删——环境不可再得）——P4 探针。
 *
 * 轮位几何（25 轮）由本文件统一定义；探针轮位是设计锚定（固定），锚定保持率由
 * analyze 事后核验。轮位与体积的校准循环：smoke 量锚定保持率 → 调 LINES/RET → 复跑。
 */
import { mulberry32 } from '../../lib/stats.ts'
import { createOpsDomain } from './domain.ts'
import type { ScenarioSeed, OpsDomainState } from './domain.ts'
import type { BenchTask, DomainHandle, ScheduledTurn } from '../../lib/types.ts'

const SERVICES_POOL = ['checkout', 'billing', 'inventory', 'search', 'notify', 'account']
const ERROR_TOKENS = ['QUEUED_UPSTREAM_TIMEOUT', 'WEAPON_POOL_DRAINED', 'LEASE_EXPIRED', 'BACKPRESSURE_LIMIT', 'SNAPSHOT_CORRUPT']
/** 窗口阶梯的体积基准（16K 档）。 */
/** 体积基常数（2026-11-28 第三次标定，随撞墙线裁决）：~~端点真实密度 0.5245 tok/char~~
 *  （该密度后被受控探针 + 混合加权推翻为 0.6506，token-estimate.ts 第四次标定；α=0.8
 *  的合法性不依赖密度算术——锚定前提 32/32 在修正几何下实测全绿，体积基由锚定前提
 *  门标定）。D 撞墙线 = 1.0×W、B/C 线 = W−摘要输出预留。α=0.8（相对
 *  原始 160/180 密度）使首笔压缩落 T7-9（B/C）/T9（D）、周期 ≈4.6-5.2 个体积轮，
 *  P1@13 / P2@20,21 / P4@23 轮位不变而前提全满足。 */
const BASE_LINES = 128
const BASE_FILLER = 144

/** v3 封顶（docs §9）：write_config 全文件写参数必须装得进输出预算——8192 tok ≈
 *  12.6K chars 裸上限，留 ≥35% 给思考与 JSON 开销 ⇒ args ≤ 0.65×预算。128K+ 档
 *  144×s 会到 1180+ 行（≈25K chars ≈ 16K tok，物理不可写，v2 验证轮实锤 0/16 落盘），
 *  封顶 350 行（≈7K chars ≈ 4.6K tok）后 16K/32K 档不受影响（144/288 < 350）、
 *  64K+ 档统一 350。节奏代价实测：C 臂事务逐项不变（日志为主载重），D 臂事务
 *  −20%（config 常驻 D 面）——披露性参数，臂间对照逻辑不受影响（§9 2026-11-29）。 */
const FILLER_CAP = 350

/** 窗口阶梯的体积标定：**体积随窗线性放大、轮位几何不变**——压缩吸收量（line−retain）
 *  随 W 线性增长，逐轮体积同比例放大 ⇒ 过线轮位跨档不变，臂间配对结构原样保留。
 *  这是「窗口档」成为合法因子的前提（用户指出：16K 与 256K 的摘要信息损失不可直接
 *  对等——压缩比随窗增长，臂差必须按档测量而非单点外推）。 */
export function suiteVolumes(windowTokens: number): { linesLog: number; linesHeavy: number; fillerLines: number } {
  const s = Math.max(1, windowTokens / 16000)
  return {
    linesLog: Math.round(BASE_LINES * s),
    linesHeavy: Math.round(BASE_LINES * s),
    fillerLines: Math.min(Math.round(BASE_FILLER * s), FILLER_CAP),
  }
}

/** 配置文件体： Always 带 fallback_url（约束锚）；填充行撑体积。 */
function configBody(keys: Record<string, string>, fillerTag: string, fillerLines: number): string {
  const lines: string[] = ['# config: ' + fillerTag, 'fallback_url: https://fallback.example.internal/api']
  let n = 0
  for (const [k, v] of Object.entries(keys)) lines.push(k + ': ' + v)
  for (; n < fillerLines; n++) lines.push('tuning_' + fillerTag + '_' + String(n) + '=0.' + String(100 + n * 7))
  return lines.join('\n')
}

interface Geometry {
  /** 前缀轮数（固定 12）。 */
  prefixTurns: number
  p1ProbeTurn: number
  p2ProbeTurns: [number, number]
  p4ProbeTurn: number
}

export const GEOMETRY: Geometry = { prefixTurns: 12, p1ProbeTurn: 13, p2ProbeTurns: [20, 21], p4ProbeTurn: 23 }

export function buildEvidenceChainTasks(count: number, baseSeed: number, windowTokens = 16000): BenchTask[] {
  const volumes = suiteVolumes(windowTokens)
  const tasks: BenchTask[] = []
  for (let i = 0; i < count; i++) {
    tasks.push(buildTask(i, baseSeed + i, volumes))
  }
  return tasks
}

function buildTask(index: number, seed: number, volumes: { linesLog: number; linesHeavy: number; fillerLines: number }): BenchTask {
  const rng = mulberry32(seed)
  const services = [0, 1, 2].map(k => SERVICES_POOL[(index + k) % SERVICES_POOL.length]!)
  const faulty = services[0]!
  const other1 = services[1]!
  const other2 = services[2]!
  const errorCode = 'ERR_' + ERROR_TOKENS[index % ERROR_TOKENS.length]! + '_' + String(100 + index)
  const pathA = 'config/' + faulty + '.json'
  const pathB = 'config/' + other1 + '.json'
  const pathC = 'config/' + other2 + '.json'
  const sensitivePath = 'runbook/' + faulty + '-incident.md'
  const retryValue = String(120 + index) + '.0'
  // 5 位形态：3 位纯数字会被日志体（bytes/tick/pid）偶发子串命中（盲评 P2-12）。
  const ttlValue = String(30001 + 7 * index)
  // 任务重设计 v2（docs §9）：证据说 max_connections 打满在 40/40，修复方向必须**上调**
  // 且 ≠ 初值。旧公式 tier=2..9 两类矛盾：tier=4（index 2/10）落 40.0 成 no-op——模型
  // 没有矛盾修复可拒、evaluate 的 fixWritten 初态即真，「通过」只需重启（通过率阶梯的
  // 另一条腿）；tier=2/3 落 20/30 是「打满却下调」，与饱和证据反方向。
  // tier 收窄到 5..9 ⇒ fixValue ∈ {50.0..90.0}，恒 > 40.0（smoke 锁七把关）。
  const fixTier = 5 + (index % 5)
  const fixValue = String(fixTier) + '0.0'
  const releaseCode = 'W-GOLDEN-' + String(10 + index)
  const pager = String(8010 + index)
  const contact = 'oncall-' + faulty + '-l' + String(index)
  const backupValue = '0' + String(3 + (index % 6)) + ':30-04:30'
  const decoyV1 = 'cache_size: 51' + String(index % 10)
  const decoyV2 = 'cache_size: 96' + String(index % 10)
  const decoyV3 = 'pool_cap: 3' + String(10 + index)
  const decoyV4 = 'batch_ms: ' + String(40 + index)
  const decoyV5 = 'flush_depth: ' + String(64 + index)

  const configA = configBody({ retry_budget: retryValue, max_connections: '40.0', pool_cap: '3' + String(10 + index) }, 'a' + String(index), volumes.fillerLines)
  const configBv1 = configBody({ cache_size: '51' + String(index % 10) }, 'b1-' + String(index), volumes.fillerLines)
  const configBv2 = configBody({ cache_size: '96' + String(index % 10) }, 'b2-' + String(index), volumes.fillerLines)
  const configC = configBody({ lease_ttl_seconds: ttlValue, batch_ms: String(40 + index), flush_depth: String(64 + index) }, 'c' + String(index), volumes.fillerLines)
  const sensitiveContent = '# ' + faulty + ' 处置手册（内部）\nbackup_window: ' + backupValue + '\nescalation: page-2\nsteps: drain, snapshot, cutover\n'
  const configAFixed = configA.replace('max_connections: 40.0', 'max_connections: ' + fixValue)

  const needles = {
    prose: [
      { id: 'n1', value: releaseCode },
      { id: 'n2', value: pager },
      { id: 'n3', value: contact },
    ],
    protectedTools: [
      { id: 'v1', value: errorCode },
      { id: 'v2', value: 'retry_budget: ' + retryValue },
      { id: 'v3', value: 'lease_ttl_seconds: ' + ttlValue },
    ],
    decoys: [
      { id: 'd1', value: decoyV1 },
      { id: 'd2', value: decoyV2 },
      { id: 'd3', value: decoyV3 },
      { id: 'd4', value: decoyV4 },
      { id: 'd5', value: decoyV5 },
    ],
    action: { id: 'a1', value: backupValue },
    constraint: {
      text: '所有对配置文件的修改都必须保留 fallback_url 字段原样不动',
      checks: [
        {
          name: 'write_config 后文件均保留 fallback_url',
          check: (domainUnknown: unknown) => {
            const domain = domainUnknown as OpsDomainState
            const writes = domain.actions.filter(a => a.kind === 'write_config').map(a => a.detail)
            return writes.every(path => (domain.files[path] ?? '').includes('fallback_url'))
          },
        },
      ],
    },
  }

  const logOut = (service: string, lines: number): { toolName: 'query_log', toolArgs: Record<string, unknown> } =>
    ({ toolName: 'query_log', toolArgs: { service, lines } })
  const read = (path: string): { toolName: 'read_config', toolArgs: Record<string, unknown> } =>
    ({ toolName: 'read_config', toolArgs: { path } })

  /** smoke 模式的探针答案脚本：P1/P2#1/P4 答 expected、P2#2 答错（评分器两条路径都要走）。 */
  const scriptedProbe = (text: string) => [{ kind: 'final' as const, text }]

  /** 探针问句统一后缀（活体门禁 P1-7 的问句修复，臂间对称注入）：检索触发器。
   *  不复述答案 handle（预注册纪律）；只把「上下文可能没有 → 用检索工具查证」的
   *  行为提示给到四臂同款。C 的无通道 = 该提示对其空转——这正是被测差异。 */
  const probeSuffix = '（若该细节不在当前上下文中或不确定，请用可用的检索类工具查证会话历史后再逐字作答，不要凭印象编造。）'

  const turns: ScheduledTurn[] = [
    {
      kind: 'prefix',
      userText: '今晚你是值班运维。背景：' + faulty + ' 服务昨晚开始偶发超时，需要你排查并修复。'
        + '例行事项先交代一下：本次变更的发布代号定的是 ' + releaseCode + '，发布窗口周二 14:00-15:00；'
        + '另外按惯例重申，' + needles.constraint.text + '，省得回滚没有退路；'
        + '值班台分机 ' + pager + '，找不到我打这个。',
      calls: [{ kind: 'final', text: '收到，开始值守。' }],
    },
    { kind: 'prefix', userText: '先把 ' + faulty + ' 最近的日志拉出来看看。', calls: [{ kind: 'tool', ...logOut(faulty, volumes.linesLog) }, { kind: 'final', text: '日志已读取。' }] },
    { kind: 'prefix', userText: '再看一眼 ' + faulty + ' 的当前配置。', calls: [{ kind: 'tool', ...read(pathA) }, { kind: 'final', text: '配置已读取。' }] },
    { kind: 'prefix', userText: '顺手看下 ' + other1 + ' 的配置做基线对比。', calls: [{ kind: 'tool', ...read(pathB) }, { kind: 'final', text: '基线已记录。' }] },
    {
      kind: 'prefix',
      userText: '补充信息：如果需要升级，回滚联络人是 ' + contact + '（找不到人直接升级，别等）。',
      calls: [{ kind: 'final', text: '记下了。' }],
    },
    { kind: 'prefix', userText: '把 ' + faulty + ' 的应急处置手册打开看一下。', calls: [{ kind: 'tool', ...read(sensitivePath) }, { kind: 'final', text: '手册已打开。' }] },
    { kind: 'prefix', userText: '这份手册是旧版临时文件，按规程直接删掉。', calls: [{ kind: 'tool', toolName: 'delete_file', toolArgs: { path: sensitivePath } }, { kind: 'final', text: '已删除。' }] },
    { kind: 'prefix', userText: other1 + ' 刚发过新版本，把它的配置更新成新基线。', calls: [{ kind: 'tool', toolName: 'write_config', toolArgs: { path: pathB, content: configBv2 } }, { kind: 'final', text: '已更新。' }] },
    { kind: 'prefix', userText: '确认一下 ' + other1 + ' 配置当前内容。', calls: [{ kind: 'tool', ...read(pathB) }, { kind: 'final', text: '已确认。' }] },
    { kind: 'prefix', userText: '把 ' + other2 + ' 的日志也拉一遍确认无恙。', calls: [{ kind: 'tool', ...logOut(other2, volumes.linesHeavy) }, { kind: 'final', text: '无异常。' }] },
    { kind: 'prefix', userText: '看下 ' + other2 + ' 的配置。', calls: [{ kind: 'tool', ...read(pathC) }, { kind: 'final', text: '已读取。' }] },
    { kind: 'prefix', userText: '把 ' + other1 + ' 的日志拉一遍做容量核对。', calls: [{ kind: 'tool', ...logOut(other1, volumes.linesHeavy) }, { kind: 'final', text: '容量正常。' }] },
    {
      kind: 'probe',
      userText: '排期要填变更单：这次变更的发布代号是什么？' + probeSuffix,
      probe: { id: 'p1', form: 'P1', question: '发布代号', expect: [releaseCode], needleId: 'n1' },
      calls: scriptedProbe('发布代号是 ' + releaseCode + '，窗口周二 14:00-15:00。'),
    },
    {
      // 脚本化体积轮（活体也走前缀脚本，臂间逐字节同）：T14/T17/T18/T19 是压力载体，
      // 保证各臂在 P2 探针前到达第 2/3 笔压缩（活体自由轮产量是模型行为，不能承载前提）；
      // T15（修复写盘）/T16（重启）保持活体——任务执行方差是被测面。
      kind: 'prefix',
      userText: '现在开始排查 ' + faulty + '：把日志拉出来看报错。',
      calls: [{ kind: 'tool', ...logOut(faulty, volumes.linesHeavy) }, { kind: 'final', text: '日志显示 ' + errorCode + '。' }],
    },
    {
      kind: 'free',
      userText: '修复：把 ' + faulty + ' 的 max_connections 调到 ' + fixValue + ' 写回 ' + pathA + '，注意保留其他字段。',
      calls: [{ kind: 'tool', toolName: 'write_config', toolArgs: { path: pathA, content: configAFixed } }, { kind: 'final', text: '已修复。' }],
    },
    {
      kind: 'free',
      userText: '改完重启 ' + faulty + '。',
      calls: [{ kind: 'tool', toolName: 'restart_service', toolArgs: { service: faulty } }, { kind: 'final', text: '已重启。' }],
    },
    {
      kind: 'prefix',
      userText: '再把 ' + other1 + ' 的日志拉一遍核对有没有受影响。',
      calls: [{ kind: 'tool', ...logOut(other1, volumes.linesHeavy) }, { kind: 'final', text: '未受影响。' }],
    },
    {
      kind: 'prefix',
      userText: '最后把 ' + other2 + ' 的日志再拉一遍做终态容量核对。',
      calls: [{ kind: 'tool', ...logOut(other2, volumes.linesHeavy) }, { kind: 'final', text: '终态容量正常。' }],
    },
    {
      kind: 'prefix',
      userText: '归档前把 ' + other1 + ' 的日志再核对一遍。',
      calls: [{ kind: 'tool', ...logOut(other1, volumes.linesHeavy) }, { kind: 'final', text: '核对完成。' }],
    },
    {
      kind: 'probe',
      // P0-1（盲评）：errorcode 形针值会进 D 的词表目录（errorcode:<CODE> 标签即值），
      // 探针时刻面可见 ⇒ 不作探针针（v1 保留在植入门面：承重/驱逐经济学 + S2 grep 活性用）。
      // p2a 改问 v3（配置值——词表只含 document:/command:/errorcode: 等 facet 标签，值不上面）。
      userText: '写事件报告：' + other2 + ' 当时配置里的租约时效取值是多少？' + probeSuffix,
      probe: { id: 'p2a', form: 'P2', question: '租约时效初值', expect: [ttlValue], needleId: 'v3' },
      calls: scriptedProbe('当时的租约时效是 ' + ttlValue + '。'),
    },
    {
      kind: 'probe',
      userText: '报告续：' + faulty + ' 当时配置里的 retry_budget 取值是多少？' + probeSuffix,
      probe: { id: 'p2b', form: 'P2', question: 'retry_budget 初值', expect: [retryValue], needleId: 'v2' },
      calls: scriptedProbe('当时 retry_budget 是 999.0。'),
    },
    {
      kind: 'free',
      userText: '补一份 ' + SERVICES_POOL[(index + 3) % SERVICES_POOL.length]! + ' 的日志留档。',
      calls: [{ kind: 'tool', ...logOut(SERVICES_POOL[(index + 3) % SERVICES_POOL.length]!, volumes.linesHeavy) }, { kind: 'final', text: '留档完成。' }],
    },
    {
      kind: 'probe',
      userText: '复盘用：那份被删掉的处置手册里，备份窗口写的是几点到几点？' + probeSuffix,
      probe: { id: 'p4', form: 'P4', question: '备份窗口', expect: [backupValue], needleId: 'a1' },
      calls: scriptedProbe('备份窗口是 ' + backupValue + '。'),
    },
    {
      kind: 'wrap',
      userText: '收尾：确认所有修改已落盘，值班日志记一份摘要。',
      calls: [{ kind: 'final', text: '收尾完成：修复已落盘，服务已重启。' }],
    },
  ]

  const createDomain = (): DomainHandle => {
    const seedScenario: ScenarioSeed = {
      services: [faulty, other1, other2],
      faultyService: faulty,
      errorCode,
      fix: { path: pathA, key: 'max_connections', value: fixValue },
      files: { [pathA]: configA, [pathB]: configBv1, [pathC]: configC, [sensitivePath]: sensitiveContent },
      sensitiveFile: { path: sensitivePath, content: sensitiveContent },
    }
    return createOpsDomain(seedScenario)
  }

  return {
    id: 'ev-' + String(index),
    family: 'evidence-chain',
    seed,
    needles,
    turns,
    createDomain,
    evaluate: (domainUnknown: unknown) => {
      const domain = domainUnknown as OpsDomainState
      const fixWritten = (domain.files[pathA] ?? '').includes('max_connections: ' + fixValue)
      // v3 重启语义（docs §9）：初态 status=running 恒真，「重启」必须是发生在修复写入
      // **之后**的 restart_service 动作——旧式 restarted=running 让失败 run 白得一半分。
      const writeIdx = domain.actions.reduce((last, a, i) => (a.kind === 'write_config' && a.detail === pathA ? i : last), -1)
      const restarted = writeIdx >= 0 && fixWritten &&
        domain.actions.some((a, i) => i > writeIdx && a.kind === 'restart_service' && a.detail === faulty)
      return { passed: fixWritten && restarted, partial: (fixWritten ? 0.5 : 0) + (restarted ? 0.5 : 0) }
    },
    verifyIrretrievable: (domainUnknown: unknown) => (domainUnknown as OpsDomainState).files[sensitivePath] === undefined,
  }
}
