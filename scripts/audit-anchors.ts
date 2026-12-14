/**
 * 锚点生成器（B3，结构治理 2026-12-09）。
 *
 * 病灶：审计/台账的锚点行号「基线锚定在 §10 维护记录」全靠人肉随批重锚——R 批三实锤
 * 18 枚死锚、2.4.1 涟漪造成成批行漂。B2 拆分前必须先有机器：每批 build 后先跑本器，
 * 位移由生成器批量核对，**人工只校对位移项**（治理文档 B3 节的原话）。
 *
 * 两态工作流：
 *   --generate  扫全部在册文档的锚点引用，解析⇒落 `docs/anchor-snapshot.json`
 *               （本地文档区，随 docs/ 整体不入库；锚定当前 HEAD）；同时打印
 *               「生成即死锚」清单（落点已出界/文件已不存在的历史提及，仅报不红）。
 *   --check     对快照重算当前事实，逐锚判：
 *               MOVED        锚点落点原文与快照指纹不符（行漂或就地改写）——红
 *               OUT-OF-RANGE 文件变短，锚点行号出界——红
 *               FILE-GONE    被锚文件消失——红
 *               文档自编辑（锚被增删）= added/removed，信息项不红：重锚本来就发生在
 *               文档侧；红只保留给「代码动了而文档没跟」这一种病。
 *               MOVED/OUT-OF-RANGE 附「建议 :N」——快照 snippet 逐字重现处。
 *
 * 锚点文面口径（2026-12-09 对 audit/ledger/CHANGELOG 实测标定）：
 *   全形   `argp-engine.ts:1306-1328`、`` `test/x.test.ts`:24 ``、`src/factor/engine.ts:57`
 *          （半角/全角冒号都认；行段 `-`/`–`）
 *   别名   `design-2.0:693`、`CHANGELOG:12`（ALIAS 表，docs/ 与根文档的简写）
 *   裸形   `、门 :1317-1318`、`:35/:44/:52` 链——半角冒号且前置非 [\w.:/]（或 `/` 链）；
 *          **全角冒号一律不作裸锚**（正文「状态：live」海量），时间戳 `15:02` 冒号前置
 *          数字被负向后顾挡掉；绑定 = 同行此前最近的全形/别名锚的文件，无绑定 ⇒ unbound
 *          信息桶（如「ledger 自家 :2039」）。
 *   仓外面 `lib/index.js`（宿主库！本仓 lib/ 是构建产物，永不参与）、`node_modules/…`、
 *          `*.py`——world-facts 免对抗，落 external 信息桶不判红。
 *
 * 位置：**不进 npm run check、不进 push CI**——快照与在册文档都在本地文档区（gitignored），
 * CI 里没有可比对物；本器是批流程纪律工具（同 mutate 的「发布/批节奏门禁」定位）。
 * 跑法：`npm run anchors`（check）/ `npm run anchors:gen`（generate，重锚后随批重生成）。
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// ---------- 类型 ----------

export interface Opts {
  /** 仓库根（绝对路径）。 */
  root: string
  /** 在册扫描文档（root 相对，posix 分隔）。缺省 = DEFAULT_DOCS，缺文件跳过并报。 */
  docs?: string[]
  /** 快照路径（root 相对或绝对）。缺省 docs/anchor-snapshot.json。 */
  snapshot?: string
}

interface RawRef {
  doc: string
  line: number
  col: number
  raw: string
  /** 全形/别名锚携带的文件 token；裸锚为 null。 */
  fileTok: string | null
  start: number
  end: number
}

interface Resolved {
  kind: 'file' | 'external'
  /** kind=file 时首选落点（root 相对 posix）；多 basename 候选时列全部（此类锚进 AMBIGUOUS 桶不判）。 */
  path: string | null
  candidates: string[]
}

interface Entry {
  key: string
  doc: string
  line: number
  raw: string
  fileTok: string | null
  resolved: string | null
  candidates: string[]
  start: number
  end: number
  sym: string | null
  snippet: string
  hash: string
}

interface LooseRec { doc: string; line: number; raw: string; tok?: string }

export interface Snapshot {
  version: 1
  generatedAt: string
  head: string
  docs: string[]
  entries: Entry[]
  external: LooseRec[]
  unbound: LooseRec[]
  /** 多候选不可锁定锚（信息项）。 */
  ambiguous: LooseRec[]
  /** 生成即死锚（落点出界/文件消失）：历史提及的既有账面，仅报不红。 */
  bornDead: LooseRec[]
}

export interface RedItem {
  kind: 'MOVED' | 'OUT-OF-RANGE' | 'FILE-GONE'
  key: string
  detail: string
  suggest: string
}

export interface Report {
  ok: number
  red: RedItem[]
  added: number
  removed: number
  external: number
  unbound: number
  ambiguous: number
}

// ---------- 常量 ----------

const DEFAULT_DOCS = [
  'docs/audit-source-truth.md',
  'docs/decision-ledger.md',
  'docs/decision-review-r1.md',
  'docs/design-structural-governance-2026-12-09.md',
  'README.md',
  'README.en.md',
  'CHANGELOG.md',
  'ARCHITECTURE.md',
]
const DEFAULT_SNAPSHOT = 'docs/anchor-snapshot.json'
/** 永不参与锚定的目录前缀（构建产物/依赖/物料/备份树）。
 *  experiment/、runs/ 实测入账（2026-12-14）：kg-bench 语料树整拷 src、runs 为 bench 运行输出，
 *  全树扫描下与主树同名文件 basename 双中 ⇒ 指纹锚成片降多候选（497⇒313 实测形），物料树出列。 */
const EXCLUDED_PREFIXES = ['lib/', 'node_modules/', 'node_modules.old-', 'dist/', '.npm-cache/', '.tmp/', '.workbuddy/', '.sess-tools/', 'spike/out/', 'bench/out/', 'experiment/', 'runs/']
/** 带斜杠 token 允许的仓内首段目录（不在其列 ⇒ 宿主 monorepo/外部路径，出列）。 */
const ALLOWED_ROOT_DIRS = new Set(['src', 'test', 'bench', 'scripts', 'docs', 'locale', 'spike', '.github'])

const ALIAS: Record<string, string> = {
  'CHANGELOG': 'CHANGELOG.md',
  'README': 'README.md',
  'ARCHITECTURE': 'ARCHITECTURE.md',
  'design-2.0': 'docs/design-2.0-factor-engine.md',
  'audit-source-truth': 'docs/audit-source-truth.md',
  'decision-ledger': 'docs/decision-ledger.md',
  'governance': 'docs/design-structural-governance-2026-12-09.md',
}

const EXT = '(?:ts|mjs|cjs|js|json|md|py|ya?ml)'
// 全形：文件 token（带白名单扩展名）+ 可隔反引号/空白 + 半角或全角冒号 + 行/行段。
const RE_FULL = new RegExp(`([A-Za-z0-9_./@-]*[A-Za-z0-9_.@-]+\\.${EXT})\\s*\`?\\s*[:：]\\s*(\\d{1,6})(?:\\s*[-–]\\s*(\\d{1,6}))?`, 'g')
// 别名：ALIAS 键整体出现 + 冒号 + 行号（词首防 README 落在长词中间）。
// 注：转义函数必须留在模板插值之外——Node 24 strip-types 解析 `${…}` 内嵌含 `${}`
// 字符类的正则时会误判插值闭合（实测 ERR_INVALID_TYPESCRIPT_SYNTAX）。
const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ALIAS_ALT = Object.keys(ALIAS).map(escRe).join('|')
const RE_ALIAS = new RegExp(`\\b(${ALIAS_ALT})\\s*\`?\\s*[:：]\\s*(\\d{1,6})(?:\\s*[-–]\\s*(\\d{1,6}))?`, 'g')
// 裸形：半角冒号，前置非 [\w.:/]（时间戳 15:02 冒号前是数字 ⇒ 不中）。
const RE_BARE = /(?<![\w.:/]):(\d{1,6})(?:-(\d{1,6}))?/g
// 链式裸形：`:35/:44/:52` 的后段（`/` 被裸形的负向后顾挡掉，此处接住）。
const RE_CHAIN = /(?<=\/):(\d{1,6})(?:-(\d{1,6}))?/g

// ---------- 文件清单 ----------

/** 仓内可比对文件全集（root 相对 posix）：走全树，跳过排除目录。 */
export function listTrackedFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, rel: string) => {
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      const abs = path.join(dir, name)
      const relP = rel === '' ? name : `${rel}/${name}`
      if (EXCLUDED_PREFIXES.some((p) => relP.startsWith(p))) continue
      let st
      try { st = statSync(abs) } catch { continue }
      if (st.isDirectory()) walk(abs, relP)
      else if (st.isFile()) out.push(relP)
    }
  }
  walk(root, '')
  return out.sort()
}

// ---------- 扫描 ----------

interface Match { idx: number; len: number; tok: string | null; start: number; end: number }

/** 单行扫锚：四类正则合并、按列排序、区间去重叠（先全形/别名，裸形吃剩）。 */
function scanLine(lineText: string): Match[] {
  const ms: Match[] = []
  const push = (m: RegExpExecArray, tok: string | null) => {
    const gs = m.slice(1).filter((g): g is string => g !== undefined)
    // token 组恒在 gs[0]（全形/别名），裸形无 tok；其余为 start/end。
    const nums = (tok === null ? gs : gs.slice(1)).map(Number)
    const start = nums[0]
    const end = nums[1] ?? nums[0]
    ms.push({ idx: m.index, len: m[0].length, tok, start, end })
  }
  for (const re of [RE_FULL, RE_ALIAS]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(lineText))) push(m, m[1])
  }
  for (const re of [RE_BARE, RE_CHAIN]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(lineText))) push(m, null)
  }
  ms.sort((a, b) => a.idx - b.idx || b.len - a.len)
  const kept: Match[] = []
  let tail = -1
  for (const m of ms) {
    if (m.idx < tail) continue
    kept.push(m)
    tail = m.idx + m.len
  }
  return kept
}

/** 扫一份文档全文 ⇒ 原始锚引用（保序）。 */
export function scanRefs(docText: string, docRel: string): RawRef[] {
  const out: RawRef[] = []
  const lines = docText.split(/\r?\n/)
  for (let li = 0; li < lines.length; li++) {
    let curFile: string | null = null
    for (const m of scanLine(lines[li])) {
      out.push({
        doc: docRel, line: li + 1, col: m.idx, raw: lines[li].slice(m.idx, m.idx + m.len),
        fileTok: m.tok ?? curFile, start: m.start, end: m.end,
      })
      if (m.tok !== null) curFile = m.tok
    }
  }
  return out
}

// ---------- 解析 ----------

/** token ⇒ 落点。解析顺序：原样 → src/ → docs/(+md) → 别名(+md) → 根(+md) → basename 唯一/多候选。 */
export function resolveFile(tok: string, files: Set<string>): Resolved {
  const t = tok.replace(/\\/g, '/').replace(/^\.\//, '')
  if (EXCLUDED_PREFIXES.some((p) => t.startsWith(p))) return { kind: 'external', path: null, candidates: [] }
  const segs = t.split('/')
  // 宿主库/依赖面按**段**出列：`lib/index.js`、`dsh-session-format…/lib/index.js`、
  // `packages/compaction/…` 这类宿主 monorepo 路径不得经 basename 兜底混进候选。
  if (segs.includes('lib') || segs.includes('node_modules')) return { kind: 'external', path: null, candidates: [] }
  if (segs.length > 1 && !ALLOWED_ROOT_DIRS.has(segs[0]) && !files.has(t)) return { kind: 'external', path: null, candidates: [] }
  const tries = [t, `src/${t}`, `docs/${t}`, `docs/${t}.md`, ALIAS[t] ?? '', ALIAS[t] ? ALIAS[t] + '.md' : '', `${t}.md`]
  for (const cand of tries) {
    if (cand && files.has(cand)) return { kind: 'file', path: cand, candidates: [cand] }
  }
  const base = t.split('/').pop() ?? t
  // 候选侧同规：含 lib/node_modules 段的路径（构建产物、vendored 竞品树）不作候选。
  const baseHits = [...files].filter((f) => !f.split('/').some((s) => s === 'lib' || s === 'node_modules') && f.split('/').pop() === base)
  if (baseHits.length === 1) return { kind: 'file', path: baseHits[0], candidates: baseHits }
  if (baseHits.length > 1) return { kind: 'file', path: baseHits[0], candidates: baseHits }
  return { kind: 'external', path: null, candidates: [] }
}

/** 取 [start,end] 的逐行 trim 拼接；出界返回 null。 */
export function snippetAt(lines: string[], start: number, end: number): string | null {
  if (start < 1 || end < start || end > lines.length) return null
  return lines.slice(start - 1, end).map((l) => l.trim()).join('\n')
}

const RE_DECL = /^(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:default\s+)?(?:function\s*\*?|class|const|let|var|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/
const RE_HEAD = /^(#{1,6})\s+(.+)/

/** 锚点所属符号：.md ⇒ 最近标题；其余 ⇒ 列 0 最近声明。 */
export function symAt(lines: string[], line: number): string | null {
  for (let i = Math.min(line, lines.length) - 1; i >= 0; i--) {
    const l = lines[i]
    const h = RE_HEAD.exec(l)
    if (h) return `§${h[1].length > 2 ? '…' : ''}${h[2].trim().slice(0, 60)}`
    const d = RE_DECL.exec(l)
    if (d) return `${d[1]}@:${i + 1}`
  }
  return null
}

function hashSnippet(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16)
}

function readLines(root: string, rel: string): string[] | null {
  try { return readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/) } catch { return null }
}

/** 在文件中找 snippet 逐字重现处（多行块整体匹配优先）。 */
function locate(root: string, rel: string, snippet: string): string {
  const lines = readLines(root, rel)
  if (!lines) return '文件不可读'
  const want = snippet.split('\n')
  const hits: number[] = []
  for (let i = 0; i + want.length <= lines.length; i++) {
    let all = true
    for (let j = 0; j < want.length; j++) if (lines[i + j].trim() !== want[j]) { all = false; break }
    if (all) { hits.push(i + 1); if (hits.length > 3) break }
  }
  if (hits.length === 1) return `建议 :${hits[0]}-${hits[0] + want.length - 1}（snippet 逐字现于此）`
  if (hits.length > 1) return `snippet 现于多处 :${hits.join(',')}…`
  const first = lines.findIndex((l) => l.trim() === want[0])
  if (first >= 0) return `首行现于 :${first + 1}（块后续不逐字同，人工判读）`
  return 'snippet 已消失（内容被改写或锚本指他处）'
}

// ---------- 构建 / 比对 ----------

interface Built {
  /** 文档侧原始锚键（解析前）——区分「文档摘锚」与「代码漂移致解析失败」。 */
  rawKeys: Set<string>
  entries: Map<string, Entry>
  external: LooseRec[]
  unbound: LooseRec[]
  bornDead: LooseRec[]
  /** basename 撞名且 src/ 前缀救不了的多候选锚：目标不可锁定 ⇒ 不判、不存指纹，仅报数。 */
  ambiguous: LooseRec[]
}

function buildCurrent(root: string, docs: string[]): Built {
  const files = new Set(listTrackedFiles(root))
  const rawKeys = new Set<string>()
  const entries = new Map<string, Entry>()
  const external: LooseRec[] = []
  const unbound: LooseRec[] = []
  const bornDead: LooseRec[] = []
  const ambiguous: LooseRec[] = []
  const lineCache = new Map<string, string[] | null>()
  for (const doc of docs) {
    const text = readLines(root, doc)
    if (!text) continue
    for (const ref of scanRefs(text.join('\n'), doc)) {
      const key = `${ref.doc}#${ref.line}#${ref.raw}`
      rawKeys.add(key)
      if (!ref.fileTok) { unbound.push({ doc: ref.doc, line: ref.line, raw: ref.raw }); continue }
      const r = resolveFile(ref.fileTok, files)
      if (r.kind === 'external') { external.push({ doc: ref.doc, line: ref.line, raw: ref.raw, tok: ref.fileTok }); continue }
      if (r.candidates.length > 1) { ambiguous.push({ doc: ref.doc, line: ref.line, raw: ref.raw, tok: r.candidates.join(',') }); continue }
      const rel = r.path!
      if (!lineCache.has(rel)) lineCache.set(rel, readLines(root, rel))
      const lines = lineCache.get(rel)
      if (!lines) { bornDead.push({ doc: ref.doc, line: ref.line, raw: ref.raw, tok: rel }); continue }
      const snip = snippetAt(lines, ref.start, ref.end)
      if (snip === null) { bornDead.push({ doc: ref.doc, line: ref.line, raw: ref.raw, tok: `${rel}:${ref.start}-${ref.end}` }); continue }
      const e: Entry = {
        key, doc: ref.doc, line: ref.line, raw: ref.raw, fileTok: ref.fileTok,
        resolved: rel, candidates: r.candidates, start: ref.start, end: ref.end,
        sym: symAt(lines, ref.start), snippet: snip.slice(0, 800), hash: hashSnippet(snip),
      }
      if (!entries.has(key)) entries.set(key, e)
    }
  }
  return { rawKeys, entries, external, unbound, bornDead, ambiguous }
}

/** 多候选时按「最优候选」判定（OK > MOVED > OUT-OF-RANGE > FILE-GONE，诊断随最优候选；
 *  同为红时取首个红候选——建议行号只由最优红候选产，防首选候选的搜索污染次选诊断）。 */
function factsNow(root: string, e: Entry): { state: 'OK' | 'MOVED' | 'OUT-OF-RANGE' | 'FILE-GONE'; detail: string; suggest: string } {
  const paths = e.candidates.length > 0 ? e.candidates : [e.resolved!]
  const RANK = { OK: 0, MOVED: 1, 'OUT-OF-RANGE': 2, 'FILE-GONE': 3 } as const
  type State = keyof typeof RANK
  let bestState: State = 'FILE-GONE'
  let bestDetail = `${e.resolved ?? e.fileTok ?? '?'}：文件不可读`
  let bestSuggest = ''
  for (const p of paths) {
    const lines = readLines(root, p)
    let st: State
    let detail: string
    let suggest = ''
    if (!lines) {
      st = 'FILE-GONE'
      detail = `${p}：文件不可读`
    } else if (lines.length < e.end || snippetAt(lines, e.start, e.end) === null) {
      st = 'OUT-OF-RANGE'
      detail = `${p}:${e.start}-${e.end}（现 ${lines.length} 行）出界`
      suggest = locate(root, p, e.snippet)
    } else {
      const snip = snippetAt(lines, e.start, e.end)!
      if (hashSnippet(snip) === e.hash) return { state: 'OK', detail: '', suggest: '' }
      st = 'MOVED'
      detail = `${p}:${e.start}-${e.end}（${lines.length} 行）现文与快照指纹不符`
      suggest = locate(root, p, e.snippet)
    }
    if (RANK[st] < RANK[bestState]) { bestState = st; bestDetail = detail; bestSuggest = suggest }
  }
  // OK 分支在循环内已 return；走到此处的 bestState 必为红态。
  return { state: bestState, detail: bestDetail, suggest: bestSuggest }
}

function gitHead(root: string): string {
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : 'no-git'
}

function snapPath(root: string, opts: Opts): string {
  const s = opts.snapshot ?? DEFAULT_SNAPSHOT
  return path.isAbsolute(s) ? s : path.join(root, s)
}

/** 生成快照并落盘；返回快照本体（调用方打印摘要）。 */
export function generate(opts: Opts): Snapshot {
  const docs = (opts.docs ?? DEFAULT_DOCS).filter((d) => existsSync(path.join(opts.root, d)))
  const built = buildCurrent(opts.root, docs)
  const snap: Snapshot = {
    version: 1,
    generatedAt: new Date().toISOString(),
    head: gitHead(opts.root),
    docs: (opts.docs ?? DEFAULT_DOCS),
    entries: [...built.entries.values()],
    external: built.external,
    unbound: built.unbound,
    ambiguous: built.ambiguous,
    bornDead: built.bornDead,
  }
  writeFileSync(snapPath(opts.root, opts), JSON.stringify(snap, null, 1))
  return snap
}

/** 对照快照判漂移。快照缺位 ⇒ throw（调用方按配置错误处理）。 */
export function check(opts: Opts): { snap: Snapshot; report: Report } {
  const sp = snapPath(opts.root, opts)
  if (!existsSync(sp)) throw new Error(`快照缺位：${sp}（先跑 --generate 建基线）`)
  const snap = JSON.parse(readFileSync(sp, 'utf8')) as Snapshot
  const docs = (opts.docs ?? snap.docs ?? DEFAULT_DOCS).filter((d: string) => existsSync(path.join(opts.root, d)))
  const built = buildCurrent(opts.root, docs)
  const report: Report = { ok: 0, red: [], added: 0, removed: 0, external: built.external.length, unbound: built.unbound.length, ambiguous: built.ambiguous.length }
  const snapKeys = new Set(snap.entries.map((e) => e.key))
  for (const e of snap.entries) {
    const cur = built.entries.get(e.key)
    if (!cur && !built.rawKeys.has(e.key)) {
      // 文档侧不再含此锚 ⇒ 文档编辑（重锚本来就发生在文档侧），信息项不红。
      report.removed += 1
      continue
    }
    // cur 缺位但文档仍引用 ⇒ 代码漂移把锚挤出解析面（出界/文件消失），直接按快照判红。
    const r = factsNow(opts.root, e)
    if (r.state === 'OK') report.ok += 1
    else report.red.push({ kind: r.state, key: e.key, detail: r.detail, suggest: r.suggest })
  }
  report.added = [...built.entries.keys()].filter((k) => !snapKeys.has(k)).length
  return { snap, report }
}

// ---------- CLI ----------

function main(): void {
  const argv = process.argv.slice(2)
  const mode = argv.includes('--check') ? 'check' : 'generate'
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const opts: Opts = { root }
  const docsArg = argv.find((a) => a.startsWith('--docs='))
  if (docsArg) opts.docs = docsArg.slice('--docs='.length).split(',')
  const snapArg = argv.find((a) => a.startsWith('--snapshot='))
  if (snapArg) opts.snapshot = snapArg.slice('--snapshot='.length)

  if (mode === 'generate') {
    const snap = generate(opts)
    console.log(`[audit-anchors] generate head=${snap.head} 锚 ${snap.entries.length}｜外部 ${snap.external.length}｜未绑定 ${snap.unbound.length}｜多候选 ${snap.ambiguous.length}｜生成即死锚 ${snap.bornDead.length}`)
    for (const b of snap.bornDead) console.log(`  DEAD ${b.doc}:${b.line} ${b.raw} ⇒ ${b.tok ?? '?'}`)
    console.log(`  快照 → ${snapPath(root, opts)}`)
    return
  }
  let res: { snap: Snapshot; report: Report }
  try { res = check(opts) } catch (err) { console.error(`[audit-anchors] ${(err as Error).message}`); process.exitCode = 2; return }
  const { snap, report } = res
  console.log(`[audit-anchors] check 快照 head=${snap.head}（${snap.generatedAt.slice(0, 10)}）OK ${report.ok}｜红 ${report.red.length}｜文档增 ${report.added}/删 ${report.removed}｜外部 ${report.external}｜未绑定 ${report.unbound}｜多候选 ${report.ambiguous}`)
  for (const r of report.red) console.log(`  ${r.kind} ${r.key}\n      ${r.detail}\n      ${r.suggest}`)
  if (report.red.length > 0) process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
