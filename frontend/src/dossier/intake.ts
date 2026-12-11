import { hasReportContent } from './content'
import { evidenceKinds, intakeItemKey, type EvidenceKind, type IntakeItem as RecordItem } from './records'

export type IntakeItem = RecordItem
export type Intake = { report: string; carrier: string; items: RecordItem[] }

export function readIntake(raw: string): Intake {
  const value = JSON.parse(raw)
  if (!value || typeof value !== 'object' || typeof value.report !== 'string' || typeof value.carrier !== 'string' || !Array.isArray(value.items)) {
    throw new Error('来件应提供报告编号、来件编号和证据条目。')
  }
  const report = value.report.trim()
  const carrier = value.carrier.trim()
  if (!report || !carrier || value.items.length === 0 || value.items.length > 100) throw new Error('来件缺少编号，或条目数超出 1 至 100 条。')
  const seen = new Set<string>()
  const items = value.items.map((entry: Partial<IntakeItem> | null): IntakeItem => {
    if (!entry || !entry.kind || !Object.prototype.hasOwnProperty.call(evidenceKinds, entry.kind) ||
        typeof entry.source !== 'number' || !Number.isSafeInteger(entry.source) || entry.source < 1 ||
        typeof entry.body !== 'string' || entry.body.length > 24000 ||
        (entry.audience !== 'review' && entry.audience !== 'public')) {
      throw new Error('存在无法识别的条目，核对证据类型、来源及使用范围。')
    }
    if (!hasReportContent(entry.body, 'review')) throw new Error('来件含空白证据。')
    const item = { kind: entry.kind, source: entry.source, body: entry.body, audience: entry.audience } as IntakeItem
    const itemKey = intakeItemKey(item)
    if (seen.has(itemKey)) throw new Error(`来件内同一来源 ${item.source} 的${evidenceKinds[item.kind].label}条目重复，请合并后再登记。`)
    seen.add(itemKey)
    return item
  })
  return { report, carrier, items }
}
