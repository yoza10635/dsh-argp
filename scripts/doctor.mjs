#!/usr/bin/env node
/**
 * dsh-argp boot doctor —— 兼容性预检的「静默跳过」探测器。
 *
 * 背景（宿主 **0.1.7-rc.1** 引入；**0.1.7-alpha.2 及更早无此机制**）：宿主启动时对
 * profile 的每个 **bundle** 跑 `evaluatePluginCompatibility`——把 bundle manifest 里
 * `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` 的 peerDependencies 逐一用
 * `semver.satisfies(运行时版本, range, { includePrerelease: true })` 对照当前运行时；
 * 任一 peer 不满足且无精确版本豁免 ⇒ 该 bundle 的 patch 层**不应用**，宿主只在
 * stderr 打一行 `skipping profile bundle …` 就照常启动。
 *
 * 机制出处（可在任意 0.1.7-rc.1 检出中直接读到，**不依赖 PR 号**——本检出是镜像/
 * fork，其 commit message 里的 PR 号在规范仓库上解析到别的内容，故不引用）：
 *   packages/boot/app-boot/src/plugin-compatibility.ts    （evaluatePluginCompatibility）
 *   packages/boot/app-boot/src/profile-compatibility.ts   （compatibility.json 精确豁免）
 *   packages/boot/app-boot/src/compatibility-preflight.ts （profile/preset 行准入）
 *   packages/boot/app-boot/src/profile.ts                 （loadProfileDirectory 的 bundle 准入）
 * ⚠️ 该机制在**源码**里；若某检出的 `lib/`（gitignored 构建产物）切到 rc.1 后未重新构建，
 * 则实际运行的 `dsh`（bin 指向 lib/）仍是预检前的行为。本 doctor 判定的是**源码声明的
 * rc.1 契约**，与"当前这个检出是否已重新构建 lib/"无关。
 *
 * 关键事实（本 doctor 存在的原因）：**bundle 被跳过时，dsh-argp 的代码根本不会被
 * 加载**——所以「构造期自检」在它要探测的那个场景里永远不会执行。唯一能在
 * 「压缩悄悄不生效」时给出诊断的，是一个**独立于插件是否被加载**的诊断器。
 *
 * 本脚本正是这个诊断器：它**不复用**插件运行时，而是
 *   1) 从你指定的 dsh 安装里找到宿主实际使用的 `semver`（保证与宿主判定逐字节一致，
 *      尤其是 prerelease 序 `rc > alpha` 这类微妙点）；
 *   2) 逐字复刻宿主 `evaluatePluginCompatibility` 的判定逻辑（见 plugin-compatibility.ts）。
 *      🔴 宿主 **0.2.1-rc.1** 起语义换代：manifest 自带 `engines.dsh` 时该范围**单独决定**
 *      准入（peerDependencies 整个被忽略，判错即拒载）；无 `engines.dsh` 才回落 peer 判定。
 *      本脚本按 `--dsh-version` 分流两代语义，早于分界版本自动用旧 peer 判定。
 *   3) 对给定的 dsh-argp manifest 报告「准入 / 将被跳过」，跳过时给出宿主同款
 *      `dsh plugin allow-version … --accept-risk` 补救命令。
 *
 * 用法：
 *   node scripts/doctor.mjs --dsh <dsh 安装根>            # 推荐：自动读版本 + 找 semver
 *   node scripts/doctor.mjs --dsh <根> --dsh-version 0.1.7-rc.1   # 覆盖要检查的版本
 *   node scripts/doctor.mjs --dsh <根> --manifest <pkg.json>      # 检查指定 manifest
 *   node scripts/doctor.mjs --dsh <根> --profile web             # 补救命令带 --profile
 *
 * 退出码：0 = 准入（无需豁免）；1 = 将被跳过（需豁免）；2 = 用法/环境错误。
 * CI 友好：`node scripts/doctor.mjs --dsh <根>` 在升级宿主后跑一遍即可守住准入。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const SCRIPT_DIR = fileURLToPath(new URL('..', import.meta.url))

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dsh') out.dsh = argv[++i]
    else if (a === '--dsh-version') out.dshVersion = argv[++i]
    else if (a === '--manifest') out.manifest = argv[++i]
    else if (a === '--profile') out.profile = argv[++i]
    else if (a === '--help' || a === '-h') out.help = true
    else out._.push(a)
  }
  return out
}

function usage() {
  return [
    'dsh-argp boot doctor — 检测 dsh-argp 是否会被宿主兼容性预检静默跳过',
    '',
    '用法:',
    '  node scripts/doctor.mjs --dsh <dsh 安装根> [--dsh-version <v>] [--manifest <pkg.json>] [--profile <name>]',
    '  （--dsh 必填；其余可选）',
    '',
    '选项:',
    '  --dsh <path>        [必填] dsh 宿主安装根（monorepo 源码检出或已发布安装）。',
    '                      脚本从它读取运行时版本，并定位宿主实际使用的 semver。',
    '  --dsh-version <v>   要对照的 dsh 版本（缺省 = 从 --dsh 安装读取）。',
    '                      用于检查「未来/其它」版本下的准入，无需真的装那个版本。',
    '  --manifest <path>   要检查的 dsh-argp package.json（缺省 = 本仓库的）。',
    '  --profile <name>    补救命令里的 --profile（仅影响提示文案）。',
    '',
    '退出码: 0 = 准入；1 = 将被跳过；2 = 用法/环境错误；3 = 宿主缺少 ARGP 依赖的同步读日志 API。',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// 从 dsh 安装里定位 semver（宿主 app-boot 声明 ^7.8.5）
//   覆盖三种布局：flat npm / pnpm 虚拟存储 / workspace 符号链接。
//   取版本最高者，保证与宿主实际加载的一致。
// ---------------------------------------------------------------------------
function findSemver(dshRoot) {
  const candidates = []
  const flat = join(dshRoot, 'node_modules', 'semver')
  if (existsSync(flat)) candidates.push(flat)
  const pnpm = join(dshRoot, 'node_modules', '.pnpm')
  if (existsSync(pnpm)) {
    for (const entry of readdirSync(pnpm)) {
      if (entry.startsWith('semver@')) {
        const dir = join(pnpm, entry, 'node_modules', 'semver')
        if (existsSync(dir)) candidates.push(dir)
      }
    }
  }
  const ws = join(dshRoot, 'packages', 'boot', 'app-boot', 'node_modules', 'semver')
  if (existsSync(ws)) candidates.push(ws)

  // 取版本最高且可加载者。用**加载到的 semver 自带的 gt** 做版本比较（完整 semver
  // 优先级，正确处理 prerelease：7.8.5 > 7.8.5-alpha、7.8.5 > 7.7.4），而非手写三段
  // 数值比较（后者把 7.8.5 与 7.8.5-alpha 视为相等，同存两版时选择是未定义序）。
  let best = null
  for (const dir of [...new Set(candidates)]) {
    let version
    try { version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version } catch { continue }
    let semver
    try { semver = createRequire(join(dir, 'package.json'))('semver') } catch { continue }
    if (typeof semver.satisfies !== 'function') continue
    if (best === null || semver.gt(version, best.version)) best = { semver, path: dir, version }
  }
  return best
}

// ---------------------------------------------------------------------------
// A1 探针：宿主是否仍提供同步事件日志读取
//   宿主 0.2.x 把 eventAt / snapshotEvents / ownEvents 标为
//   `@deprecated … new calls are prohibited`：现有逻辑可留、禁止新增调用。
//   ARGP 是同步引擎（decide() 不能 await），全部日志读取收口在 src/log-access.ts；
//   这条探针在升级宿主后回答「这个唯一接缝还能不能用」。只读宿主声明文件，不加载代码。
// ---------------------------------------------------------------------------
// 0.2.3-alpha 线：session 声明自 index 拆出到 session.d.ts（index 变为纯 re-export，
// A1 门控正则在 index 上恒不命中）——installed 布局候选以 session.d.ts 优先。
const LOG_READ_DECL_CANDIDATES = [
  'packages/session/src/index.ts',
  'packages/session/lib/types/index.d.ts',
  'node_modules/@deepseek-ai/dsh-session/lib/types/session.d.ts',
  'node_modules/@deepseek-ai/dsh-session/lib/types/index.d.ts',
  'node_modules/@deepseek-ai/dsh-session/lib/index.d.ts',
  'node_modules/@deepseek-ai/dsh-session/dist/index.d.ts',
]

// 宿主 token-meter 的 estimate 模块落位（源码检出 / 已发布安装两种布局）。
const TOKEN_METER_ESTIMATE_CANDIDATES = [
  'packages/llm/token-meter/src/estimate.ts',
  'node_modules/@deepseek-ai/dsh-token-meter/lib/types/estimate.js',
  'node_modules/@deepseek-ai/dsh-token-meter/lib/estimate.js',
  'node_modules/@deepseek-ai/dsh-token-meter/dist/estimate.js',
]

/** 本包 `src/constants.ts` 的 `HOST_CHARS_PER_TOKEN`（探针对照基准；改常量须同步改这里）。 */
const PLUGIN_HOST_CHARS_PER_TOKEN = 4

function probeLogReadApi(dshRoot) {
  for (const rel of LOG_READ_DECL_CANDIDATES) {
    const file = join(dshRoot, rel)
    if (!existsSync(file)) continue
    let text
    try { text = readFileSync(file, 'utf8') } catch { continue }
    // 只认真正声明 Session 的文件，避免误读无关 index
    if (!/snapshotEvents\s*[(:]|eventAt\s*\(|\bclass Session\b/.test(text)) continue
    return {
      file,
      snapshotEvents: /snapshotEvents\s*[(:]/.test(text),
      eventAt: /eventAt\s*\(/.test(text),
      ownEvents: /ownEvents\s*\(/.test(text),
      legacyEvents: /get events\(|\bevents:\s*readonly SessionEvent\[\]/.test(text),
      deprecated: /new calls are prohibited/.test(text),
    }
  }
  return null
}

/**
 * 宿主 token-meter 的固定字符密度（`CHARS_PER_TOKEN`）探针。
 *
 * 本包 `src/constants.ts` 的 `HOST_CHARS_PER_TOKEN = 4` 靠**手工同步**宿主私有常量
 * （宿主 `estimate.js`/`estimate.ts` 里的 `const CHARS_PER_TOKEN`，声明文件只导出
 * `ROLE_OVERHEAD`）。漂移的后果是宿主 running total / WebUI 的每笔剪枝账系统性偏移
 * （账目一致性，非协议违约——invariant 只查非负整数），但插件侧无从察觉。
 *
 * 本探针把「手工同步责任」变成「升级宿主后跑一次即可发现」：读不到宿主文件 ⇒ 静默跳过；
 * 读到的值与本包不一致 ⇒ 只打 warn，**不新增退出码**（账目偏移不该阻断启动）。
 *
 * @param dshRoot - dsh 宿主安装根。
 * @returns `{ file, value }`（读到时）或 `null`（读不到 / 无该常量）。
 */
function probeTokenMeterDensity(dshRoot) {
  for (const rel of TOKEN_METER_ESTIMATE_CANDIDATES) {
    const file = join(dshRoot, rel)
    if (!existsSync(file)) continue
    let text
    try { text = readFileSync(file, 'utf8') } catch { continue }
    // 只认字面量声明（`const CHARS_PER_TOKEN = 4`），不认引用/计算式——宁可读不到。
    const m = /\bconst\s+CHARS_PER_TOKEN\s*=\s*(\d+)\s*;?/.exec(text)
    if (m === null) continue
    return { file, value: Number(m[1]) }
  }
  return null
}

// ---------------------------------------------------------------------------
// 从 dsh 安装读取运行时版本
//   monorepo 源码检出: packages/boot/app-boot/package.json
//   已发布安装:       node_modules/@deepseek-ai/dsh-app-boot/package.json
// ---------------------------------------------------------------------------
function readDshVersion(dshRoot) {
  const candidates = [
    join(dshRoot, 'packages', 'boot', 'app-boot', 'package.json'),
    join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'),
    join(dshRoot, 'package.json'),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const pkg = JSON.parse(readFileSync(p, 'utf8'))
      // 只认 app-boot 包或名为 dsh 的根包，避免误读无关 package.json
      if (pkg.name === '@deepseek-ai/dsh-app-boot' || pkg.name === 'dsh' || pkg.name === 'deepseek-harness') {
        if (typeof pkg.version === 'string') return pkg.version
      }
    } catch {
      // 尝试下一个
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 逐字复刻宿主 evaluatePluginCompatibility 的判定（plugin-compatibility.ts）
//   返回 { peers, name, version, via }：peers 为空 = 准入。
//
// 🔴 宿主两代语义（分界 = 0.2.1-rc.1，引入 commit 3de3a977e0）：
//   - <  0.2.1-rc.1：只看 peerDependencies 里的 @deepseek-ai/dsh* 项。
//   - >= 0.2.1-rc.1：manifest 自带 engines.dsh 时**该范围单独决定准入、
//     peerDependencies 整个被忽略**（unmetRequirements 直接 return）；
//     没有 engines.dsh 才回落旧 peer 判定。workspace:* 占位符仅对 peer 有效，
//     engines.dsh 用 workspace: 一律视为不满足。两代都用 includePrerelease。
//   因此运行时版本必须参与分流，否则对 0.2.1+ 宿主会复刻错判定。
// ---------------------------------------------------------------------------
const ENGINES_DSH_RULE_SINCE = '0.2.1-rc.1'

function satisfies(runtimeVersion, range, semver) {
  return range.trim() !== '' && semver.satisfies(runtimeVersion, range, { includePrerelease: true })
}

function evaluatePluginCompatibility(manifest, runtimeVersion, semver) {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('manifest must be an object')
  const engines = Object.hasOwn(manifest, 'engines') && manifest.engines !== null && typeof manifest.engines === 'object'
    ? manifest.engines
    : {}
  const enginesRuleActive = !semver.lt(runtimeVersion, ENGINES_DSH_RULE_SINCE)
  if (enginesRuleActive && Object.hasOwn(engines, 'dsh')) {
    const range = engines.dsh
    if (typeof range !== 'string') throw new Error('engines.dsh must be a string')
    const peers = satisfies(runtimeVersion, range, semver) ? {} : { 'engines.dsh': range }
    return { peers, name: manifest.name, version: manifest.version, via: 'engines.dsh' }
  }
  if (!Object.hasOwn(manifest, 'peerDependencies')) return { peers: {}, name: manifest.name, version: manifest.version, via: 'peerDependencies' }
  const dependencies = manifest.peerDependencies
  if (typeof dependencies !== 'object' || dependencies === null || Array.isArray(dependencies)) {
    throw new Error('peerDependencies must be an object')
  }
  const peers = {}
  for (const [name, range] of Object.entries(dependencies)) {
    if (typeof range !== 'string') throw new Error(`peerDependencies[${name}] must be a string`)
    // 宿主只检查 dsh 系 peer；cordis / schemastery 等不在准入范围
    if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue
    const requirement = ['workspace:^', 'workspace:~', 'workspace:*'].includes(range) ? runtimeVersion : range
    if (!satisfies(runtimeVersion, requirement, semver)) {
      peers[name] = range
    }
  }
  const via = enginesRuleActive ? 'peerDependencies（engines.dsh 缺失，回落 peer）' : 'peerDependencies（宿主 < 0.2.1-rc.1，无 engines.dsh 规则）'
  return { peers, name: manifest.name, version: manifest.version, via }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(usage())
    return 0
  }

  // 1) 定位 dsh 安装 + semver
  let dshRoot = args.dsh
  if (!dshRoot) {
    console.error('error: 缺少 --dsh <dsh 安装根>（脚本需从它读取运行时版本并定位宿主实际使用的 semver）')
    console.error('')
    console.error(usage())
    return 2
  }
  dshRoot = resolve(isAbsolute(dshRoot) ? dshRoot : process.cwd(), dshRoot)
  if (!existsSync(dshRoot)) {
    console.error(`error: --dsh 路径不存在: ${dshRoot}`)
    return 2
  }
  const found = findSemver(dshRoot)
  if (!found) {
    console.error(`error: 在 ${dshRoot} 里找不到可用的 semver（宿主 app-boot 依赖它做准入判定）`)
    console.error('       确认 --dsh 指向的是完整安装（含 node_modules）。')
    return 2
  }

  // 2) 确定要对照的 dsh 版本
  const runtimeVersion = args.dshVersion ?? readDshVersion(dshRoot)
  if (!runtimeVersion) {
    console.error(`error: 无法从 ${dshRoot} 读取 dsh 版本；请显式传 --dsh-version <v>`)
    return 2
  }
  if (!found.semver.valid(runtimeVersion)) {
    console.error(`error: dsh 版本 "${runtimeVersion}" 不是合法 semver`)
    return 2
  }

  // 2.5) 机制适用性：兼容性预检是 0.1.7-rc.1 才引入的。对照版本早于它时，
  //      宿主根本没有这道准入检查——bundle 不会因 peer 不兼容被跳过，
  //      下面的"准入"结论是空真（vacuous），提示以免误读。
  if (found.semver.lt(runtimeVersion, '0.1.7-rc.1')) {
    console.log(`⚠️  dsh ${runtimeVersion} 早于 0.1.7-rc.1——兼容性预检机制尚不存在。`)
    console.log(`    该宿主不会因 peer 不兼容跳过 bundle；本次"准入"结论是空真，`)
    console.log(`    不代表对 0.1.7-rc.1+ 的准入。要检查未来准入请用 --dsh-version 0.1.7-rc.1 或更高。`)
    console.log('')
  }

  // 2.6) A1 探针：同步读日志 API 是否仍在（ARGP 的唯一单点依赖）
  const logRead = probeLogReadApi(dshRoot)

  // 2.7) 账目口径探针：宿主 token-meter 的 CHARS_PER_TOKEN 是否仍与本包一致
  const density = probeTokenMeterDensity(dshRoot)

  // 3) 读取要检查的 dsh-argp manifest
  const manifestPath = args.manifest
    ? resolve(isAbsolute(args.manifest) ? args.manifest : process.cwd(), args.manifest)
    : join(SCRIPT_DIR, 'package.json')
  if (!existsSync(manifestPath)) {
    console.error(`error: manifest 不存在: ${manifestPath}`)
    return 2
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    console.error(`error: manifest 不是合法 JSON: ${error.message}`)
    return 2
  }

  // 4) 判定
  let result
  try {
    result = evaluatePluginCompatibility(manifest, runtimeVersion, found.semver)
  } catch (error) {
    console.error(`error: manifest 的 peerDependencies 形状非法: ${error.message}`)
    return 2
  }

  const { name, version, peers, via } = result
  const key = `${name}@${version}`
  const enginesDsh = typeof manifest.engines?.dsh === 'string' ? manifest.engines.dsh : undefined
  const peerCount = Object.keys(manifest.peerDependencies ?? {}).filter(
    (n) => n === '@deepseek-ai/dsh' || n.startsWith('@deepseek-ai/dsh-'),
  ).length

  console.log(`dsh-argp boot doctor`)
  console.log(`  manifest   : ${key}  (${manifestPath})`)
  console.log(`  dsh runtime: ${runtimeVersion}  (semver ${found.version} @ ${found.path})`)
  if (enginesDsh !== undefined) {
    console.log(`  engines.dsh: "${enginesDsh}"`)
    console.log(`  判定依据   : ${via}`)
  }
  console.log(`  dsh peers  : ${peerCount} 个 @deepseek-ai/dsh* peer（宿主 >=0.2.1-rc.1 且声明 engines.dsh 时不参与判定）`)
  if (logRead === null) {
    console.log(`  log read   : (未找到宿主 session 声明，跳过 A1 探针)`)
  } else {
    const marks = [
      logRead.snapshotEvents ? 'snapshotEvents ✓' : 'snapshotEvents ✗',
      logRead.eventAt ? 'eventAt ✓' : 'eventAt ✗',
      logRead.ownEvents ? 'ownEvents ✓' : 'ownEvents ✗',
      logRead.legacyEvents ? 'events getter ✓' : 'events getter ✗',
    ].join('  ')
    console.log(`  log read   : ${marks}${logRead.deprecated ? '  (declared @deprecated: new calls prohibited)' : ''}`)
    console.log(`               源: ${logRead.file}`)
  }
  if (density === null) {
    console.log(`  density    : (未找到宿主 token-meter estimate，跳过账目口径探针)`)
  } else if (density.value === PLUGIN_HOST_CHARS_PER_TOKEN) {
    console.log(`  density    : 宿主 CHARS_PER_TOKEN = ${density.value} ✓（与本包 HOST_CHARS_PER_TOKEN 一致）`)
  } else {
    console.log(`  density    : 宿主 CHARS_PER_TOKEN = ${density.value} ✗（本包 HOST_CHARS_PER_TOKEN = ${PLUGIN_HOST_CHARS_PER_TOKEN}）`)
    console.log(`               源: ${density.file}`)
    console.log(`               ⚠️  口径漂移：shadowedTokenCount 按本包常量计价，宿主 running total / WebUI 的`)
    console.log(`                   每笔剪枝账会系统性偏移（账目一致性，非协议违约）。升级宿主后请核对`)
    console.log(`                   src/constants.ts 的 HOST_CHARS_PER_TOKEN 是否需同步。`)
  }
  console.log('')

  if (logRead !== null && !logRead.snapshotEvents && !logRead.eventAt && !logRead.legacyEvents) {
    console.log(`❌ 宿主缺少同步读日志 API：dsh ${runtimeVersion} 的 Session 既不暴露 snapshotEvents/eventAt，`)
    console.log(`   也没有 legacy events getter。`)
    console.log(`   dsh-argp 的召回面、账本重建、观察路全部依赖它（src/log-access.ts 是唯一入口），`)
    console.log(`   此时压缩会在首次读取日志时失败——先确认 --dsh 指向完整安装；`)
    console.log(`   若宿主确实移除了同步读，需把 log-access 迁移到异步读取后端再升级。`)
    return 3
  }

  if (Object.keys(peers).length === 0) {
    console.log(`✅ 准入：${key} 与 dsh ${runtimeVersion} 兼容（依据：${via}）。`)
    console.log(`   无需豁免；bundle 的 patch 层会被正常应用，dsh-argp 会加载。`)
    return 0
  }

  console.log(`❌ 将被跳过：${key} 与 dsh ${runtimeVersion} 不兼容（依据：${via}）。`)
  console.log(`   不满足的要求：`)
  for (const [p, range] of Object.entries(peers)) {
    console.log(`     - ${p}: "${range}"  不满足运行时 ${runtimeVersion}`)
  }
  console.log('')
  console.log(`   后果：宿主启动时该 bundle 的 patch 层不应用，dsh-argp 不会加载，`)
  console.log(`         压缩/剪枝静默失效——宿主只在 stderr 打一行 "skipping profile bundle"。`)
  console.log('')
  const profileFlag = args.profile ? ` --profile ${args.profile}` : ''
  console.log(`   若确认要承担该风险，授予精确版本豁免（宿主同款命令）：`)
  console.log(`     dsh plugin${profileFlag} allow-version ${key} --dsh-version ${runtimeVersion} --accept-risk`)
  console.log(`   或升级 dsh-argp 到与该 dsh 运行时兼容的版本（推荐）。`)
  return 1
}

process.exit(main())
