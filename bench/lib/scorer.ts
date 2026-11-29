/**
 * 评分器：探针 exact-match + P3 约束遵从 + 套件任务判分。
 * 质量主张只建立在这三类上；机制层量（压缩率、协议、锚定）走 analyze，不进质量分。
 */
import type { BenchTask, RunRecord } from './types.ts'

export interface RunScores {
  probes: { probeId: string; form: string; correct: boolean; matched: string | null; answerChars: number }[]
  constraint: { name: string; pass: boolean }[]
  task: { passed: boolean; partial: number }
}

/** 探针 exact-match：答案包含任一期望值即正确（值是唯一承重 token，子串即逐字）。 */
export function probeCorrect(answer: string, expect: readonly string[]): { correct: boolean; matched: string | null } {
  for (const v of expect) {
    if (answer.includes(v)) return { correct: true, matched: v }
  }
  return { correct: false, matched: null }
}

export function scoreRun(task: BenchTask, record: RunRecord): RunScores {
  const probes = record.probeAnswers.map(a => {
    const spec = task.turns.find(t => t.probe?.id === a.probeId)?.probe
    const expect = spec?.expect ?? []
    const { correct, matched } = probeCorrect(a.text, expect)
    return { probeId: a.probeId, form: a.form, correct, matched, answerChars: a.text.length }
  })
  const constraint = task.needles.constraint.checks.map(c => ({ name: c.name, pass: c.check(record.domainFinal) }))
  const taskVerdict = task.evaluate(record.domainFinal)
  return { probes, constraint, task: taskVerdict }
}
