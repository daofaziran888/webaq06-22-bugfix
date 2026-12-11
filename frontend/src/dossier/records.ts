import type { EntryRow } from '@/data/types'
import { hasReportContent } from './content'

export const evidenceKinds = {
  indicator: { label: '指标采集', title: '指标名称', detail: '当前数值' },
  alert: { label: '预警信号', title: '指标名称', detail: '当前状态' },
  measure: { label: '处置措施', title: '措施内容', detail: '执行期限' },
  review: { label: '复核结论', title: '复核意见', detail: '复核日期' },
  stress: { label: '压力测试', title: '测试场景', detail: '模拟结果' },
  history: { label: '历史追溯', title: '追溯期间', detail: '数据快照' },
  track: { label: '跟踪整改', title: '整改事项', detail: '当前进展' },
  handover: { label: '任务交接', title: '接手分析师', detail: '交接编号' },
} as const

export type EvidenceKind = keyof typeof evidenceKinds
export type Audience = 'public' | 'review'
export type Decision = 'pending' | 'accepted' | 'returned'
export type Basis = 'initial' | 'correction' | 'erratum'

/** 一条来件证据。来源指向同报告下的业务记录。 */
export type IntakeItem = {
  kind: EvidenceKind
  source: number
  audience: Audience
  body: string
}

/** 一批来件。同一来件号可以分多版登记，但每一版的内容必须可核。 */
export type Intake = { report: string; carrier: string; items: IntakeItem[] }

export type Section = {
  id: string
  kind: EvidenceKind
  source: number
  title: string
  body: string
  audience: Audience
  decision: Decision
  /** 由哪一批来件带入；直接摘录的业务记录没有来件号。 */
  carrier?: string
  /** 本卡实际采用的来件版本号。 */
  carrierVersion?: number
  /** 本卡所依据的来件性质：原收件、更正或独立勘误。 */
  basis?: Basis
  /** 用来区分同一来件内不同条目的稳定键。 */
  itemKey?: string
  /** 登记时本卡正文的摘要，用于对照版本记录。 */
  digest?: string
}

/** 一版已登记的来件。正文随版本留存，之后的重投或更正不会改写它。 */
export type IntakeVersion = {
  carrier: string
  version: number
  relation: 'initial' | 'correction' | 'erratum'
  digest: string
  items: IntakeItem[]
  registeredAt: string
}

export type Edition = { number: number; sections: Section[]; state: 'issued' | 'archived' }
export type Dossier = {
  sectionList: Section[]
  editions: Edition[]
  sequence: number
  intakes: IntakeVersion[]
}

export const intakeRelationLabels: Record<IntakeVersion['relation'], string> = {
  initial: '原收件',
  correction: '更正',
  erratum: '独立勘误',
}

const key = 'risk-report-desk:dossiers'

function readRecords(): Record<string, Dossier> {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (records && typeof records === 'object' && !Array.isArray(records)) return records as Record<string, Dossier>
  } catch {
    // Unreadable storage is handled as an empty collection.
  }
  return {}
}

/** 兼容旧数据：补齐来件登记和版本字段，不丢已有复核材料。 */
export function normalizeDossier(value: Partial<Dossier> | null | undefined): Dossier {
  const sectionList = Array.isArray(value?.sectionList) ? value!.sectionList : []
  const editions = Array.isArray(value?.editions) ? value!.editions : []
  return {
    sectionList,
    editions,
    sequence: Number.isSafeInteger(value?.sequence) ? value!.sequence! : editions.reduce((max, item) => Math.max(max, item.number), 0),
    intakes: Array.isArray(value?.intakes) ? value!.intakes.map((record) => {
      const items = Array.isArray(record?.items) ? record.items.map((item) => ({ ...item })) : []
      return { ...record, items, digest: intakeDigest(items) }
    }) : [],
  }
}

export function readDossier(report: string): Dossier {
  const records = readRecords()
  const dossier = Object.prototype.hasOwnProperty.call(records, report) ? records[report] : undefined
  if (dossier && Array.isArray(dossier.sectionList) && Array.isArray(dossier.editions) && Number.isSafeInteger(dossier.sequence)) {
    return normalizeDossier(dossier)
  }
  return { sectionList: [], editions: [], sequence: 0, intakes: [] }
}

export function saveDossier(report: string, dossier: Dossier): void {
  const records = readRecords()
  Object.defineProperty(records, report, { value: normalizeDossier(dossier), enumerable: true, configurable: true })
  localStorage.setItem(key, JSON.stringify(records))
}

function newId(): string {
  const source = globalThis.crypto
  if (source && typeof source.randomUUID === 'function') return source.randomUUID()
  return `section-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

/**
 * 条目身份：证据类型 + 来源 + 使用范围。
 *
 * 同一来源可同时给出对外和内部两个版本，按使用范围区分成两张卡；
 * 同来源同范围重复给出视为来件自身重复，读入时已拒绝。
 */
export function intakeItemKey(item: IntakeItem): string {
  return `${item.kind}:${item.source}:${item.audience}`
}

function canonicalItem(item: IntakeItem) {
  return { kind: item.kind, source: item.source, audience: item.audience, body: item.body }
}


/** 整批来件的规范串。条目顺序不影响原样重投的判定。 */
function canonicalIntake(items: IntakeItem[]): string {
  const canonical = items
    .map(canonicalItem)
    .slice()
    .sort((left, right) => {
      const leftKey = intakeItemKey(left)
      const rightKey = intakeItemKey(right)
      if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1
      return left.body < right.body ? -1 : left.body > right.body ? 1 : 0
    })
  return JSON.stringify(canonical)
}

function hashText(text: string): string {
  let first = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    first = Math.imul(first ^ text.charCodeAt(index), 0x01000193)
  }
  let second = 0x9e3779b9
  for (let index = text.length - 1; index >= 0; index -= 1) {
    second = Math.imul(second ^ text.charCodeAt(index), 0x85ebca6b)
  }
  return `${text.length.toString(36)}.${(first >>> 0).toString(36)}.${(second >>> 0).toString(36)}`
}

function itemDigest(item: IntakeItem): string {
  return hashText(JSON.stringify(canonicalItem(item)))
}

/** 整批来件的内容摘要，用于展示和快速筛查；原样重投按规范串逐字比对。 */
export function intakeDigest(items: IntakeItem[]): string {
  return hashText(canonicalIntake(items))
}

function sameIntake(left: IntakeItem[], right: IntakeItem[]): boolean {
  return canonicalIntake(left) === canonicalIntake(right)
}

/** 更正判断：正文或使用范围任一变化都算条目发生变化。 */
function sameItem(left: IntakeItem, right: IntakeItem): boolean {
  return left.body === right.body && left.audience === right.audience
}

function findIntake(dossier: Dossier, carrier: string): IntakeVersion[] {
  return (dossier.intakes ?? []).filter((record) => record.carrier === carrier)
}

export type IntakeState = 'new' | 'verbatim' | 'conflict'
export type IntakeInspection = {
  state: IntakeState
  /** 内容完全一致时命中的已登记版本。 */
  matchedVersion?: number
  /** 同一来件号最新的已登记版本。 */
  latestVersion?: number
  /** 与最新版本相比发生变化的条目数。 */
  changed: number
  /** 与最新版本相比未变化的条目数。 */
  unchanged: number
}

/**
 * 登记前检查来件状态。
 *
 * - new:      该来件号尚无登记
 * - verbatim: 与已登记的任一版内容完全一致（原样重投，不新增复核卡）
 * - conflict: 同一来件号已有不同内容的登记（两次交接冲突，需确认登记性质）
 */
export function inspectIntake(dossier: Dossier, intake: Intake): IntakeInspection {
  const versions = findIntake(normalizeDossier(dossier), intake.carrier)
  if (!versions.length) return { state: 'new', changed: intake.items.length, unchanged: 0 }
  const matched = versions.find((record) => sameVersion(record, intake.carrier, intake.items))
  if (matched) return { state: 'verbatim', matchedVersion: matched.version, latestVersion: matched.version, changed: 0, unchanged: intake.items.length }
  const latest = versions.reduce((max, record) => record.version > max.version ? record : max, versions[0])
  const latestByKey = new Map(latest.items.map((item) => [intakeItemKey(item), item]))
  let changed = 0
  let unchanged = 0
  for (const item of intake.items) {
    const previous = latestByKey.get(intakeItemKey(item))
    if (previous && sameItem(previous, item)) unchanged += 1
    else changed += 1
  }
  return { state: 'conflict', latestVersion: latest.version, changed, unchanged }
}

export type IntakeMode = 'update' | 'erratum'
export type RegisterStatus = 'registered' | 'verbatim' | 'conflict' | 'invalid'
export type RegisterResult = {
  dossier: Dossier
  status: RegisterStatus
  carrier: string
  added: number
  updated: number
  version?: number
  latestVersion?: number
  message: string
}

function buildSection(intake: Intake, item: IntakeItem, row: EntryRow, version: number, basis: Basis): Section {
  const fields = evidenceKinds[item.kind]
  return {
    id: newId(),
    kind: item.kind,
    source: item.source,
    title: String(row[fields.title] || `记录 ${item.source}`),
    body: item.body,
    audience: item.audience,
    decision: 'pending',
    carrier: intake.carrier,
    carrierVersion: version,
    basis,
    itemKey: intakeItemKey(item),
    digest: itemDigest(item),
  }
}

function buildVersion(intake: Intake, version: number, relation: IntakeVersion['relation']): IntakeVersion {
  return {
    carrier: intake.carrier,
    version,
    relation,
    digest: intakeDigest(intake.items),
    items: intake.items.map((item) => ({ ...item })),
    registeredAt: new Date().toISOString(),
  }
}

function missingSource(intake: Intake, sources: Record<string, EntryRow[]>): string | null {
  for (const item of intake.items) {
    const row = (sources[item.kind] ?? []).find(
      (entry) => Number(entry.id) === item.source && String(entry['报告编号'] ?? '') === intake.report,
    )
    if (!row) return `报告 ${intake.report} 缺少来源 ${item.source}（${evidenceKinds[item.kind].label}）。`
  }
  return null
}

function sourceRow(intake: Intake, item: IntakeItem, sources: Record<string, EntryRow[]>): EntryRow {
  return (sources[item.kind] ?? []).find(
    (entry) => Number(entry.id) === item.source && String(entry['报告编号'] ?? '') === intake.report,
  )!
}

function sameVersion(version: IntakeVersion, carrier: string, items: IntakeItem[]): boolean {
  return version.carrier === carrier && sameIntake(version.items, items)
}

/**
 * 登记一批来件。
 *
 * 同一来件号重开后再原样登记不会新增复核卡；内容有差异时必须明确按
 * 「原件的更正」或「独立勘误」登记，避免把两次交接混为一批。
 *
 * - update:  作为原来件的更新凭据。尚未处理的同一条目就地改用更正后的正文，
 *            已受理/已签发的版本不改写、不重开；已采用的条目另加一张更正卡。
 * - erratum: 更正另有待办。原来件的未处理项仍按原收件办理，勘误单独建卡。
 *
 * 不传 mode 且同一来件号内容冲突时只报告冲突，不改动材料。
 */
export function registerIntake(
  dossier: Dossier,
  intake: Intake,
  sources: Record<string, EntryRow[]>,
  mode?: IntakeMode,
): RegisterResult {
  const current = normalizeDossier(dossier)
  const versions = findIntake(current, intake.carrier)
  const exact = versions.find((record) => sameVersion(record, intake.carrier, intake.items))
  if (exact) {
    return {
      dossier: current,
      carrier: intake.carrier,
      status: 'verbatim',
      added: 0,
      updated: 0,
      version: exact.version,
      message: `同一来件号 ${intake.carrier} 第 ${exact.version} 版已登记，本次为原样重投，未新增复核材料。`,
    }
  }

  const missing = missingSource(intake, sources)
  if (missing) {
    return { dossier: current, carrier: intake.carrier, status: 'invalid', added: 0, updated: 0, message: missing }
  }

  const latest = versions.length
    ? versions.reduce((max, record) => record.version > max.version ? record : max, versions[0])
    : undefined

  if (latest && !mode) {
    return {
      dossier: current,
      carrier: intake.carrier,
      status: 'conflict',
      added: 0,
      updated: 0,
      latestVersion: latest.version,
      message: `同一来件号 ${intake.carrier} 已有第 ${latest.version} 版且内容不一致，两次交接存在冲突；请确认作为原件的更正，或独立登记为后办勘误。`,
    } as RegisterResult
  }

  const version = (latest?.version ?? 0) + 1
  const relation: IntakeVersion['relation'] = !latest ? 'initial' : mode === 'erratum' ? 'erratum' : 'correction'
  const versionRecord = buildVersion(intake, version, relation)
  let sectionList = current.sectionList.slice()
  let added = 0
  let updated = 0

  if (!latest) {
    for (const item of intake.items) {
      sectionList.push(buildSection(intake, item, sourceRow(intake, item, sources), version, 'initial'))
      added += 1
    }
  } else {
    const latestByKey = new Map(latest.items.map((item) => [intakeItemKey(item), item]))
    for (const item of intake.items) {
      const previous = latestByKey.get(intakeItemKey(item))
      if (previous && sameItem(previous, item)) continue
      const row = sourceRow(intake, item, sources)
      if (mode === 'erratum') {
        sectionList.push(buildSection(intake, item, row, version, 'erratum'))
        added += 1
        continue
      }
      // 更正只是更新原来件的未处理项；已经受理/已签发的卡保持原样，另建更正卡。
      // 独立勘误的待办卡属于另一条办理线，不能被「更正」就地改写。
      let pendingIndex = -1
      for (let index = sectionList.length - 1; index >= 0; index -= 1) {
        const section = sectionList[index]
        if (section.carrier === intake.carrier && section.itemKey === intakeItemKey(item) &&
            section.decision === 'pending' && section.basis !== 'erratum') {
          pendingIndex = index
          break
        }
      }
      if (pendingIndex >= 0) {
        const section = sectionList[pendingIndex]
        sectionList[pendingIndex] = {
          ...section,
          body: item.body,
          audience: item.audience,
          title: String(row[evidenceKinds[item.kind].title] || section.title),
          carrierVersion: version,
          basis: 'correction',
          digest: itemDigest(item),
        }
        updated += 1
      } else {
        sectionList.push(buildSection(intake, item, row, version, 'correction'))
        added += 1
      }
    }
  }

  const next: Dossier = {
    ...current,
    sectionList,
    intakes: [...current.intakes, versionRecord],
  }

  const message = !latest
    ? `${intake.carrier} 的 ${added} 条证据已进入复核（第 ${version} 版，原收件）。`
    : mode === 'erratum'
      ? `已独立登记 ${intake.carrier} 第 ${version} 版勘误：新增待办 ${added} 张；原件未处理项仍按第 ${latest.version} 版办理。`
      : `已登记 ${intake.carrier} 第 ${version} 版更正：未处理项就地更新 ${updated} 张，已采用条目另建更正卡 ${added} 张。`

  return { dossier: next, carrier: intake.carrier, status: 'registered', added, updated, version, message }
}

/** 作为原来件更新凭据登记（未处理项据更正后的来件办）。 */
export function registerIntakeUpdate(dossier: Dossier, intake: Intake, sources: Record<string, EntryRow[]>): RegisterResult {
  return registerIntake(dossier, intake, sources, 'update')
}

/** 独立登记为后办勘误（原件未处理项仍按原收件办理）。 */
export function registerIntakeErratum(dossier: Dossier, intake: Intake, sources: Record<string, EntryRow[]>): RegisterResult {
  return registerIntake(dossier, intake, sources, 'erratum')
}

export type SectionBasis = {
  carrier: string
  version: number
  relation: IntakeVersion['relation']
  label: string
  digest?: string
  registeredAt?: string
  verified: boolean
}

/**
 * 读取一张复核卡当次实际采用的依据。
 *
 * 正文与版本记录中的摘要一致时 verified 为真；依据不会因为后来重投或更正
 * 而改取最新正文。
 */
export function basisForSection(dossier: Dossier, section: Section): SectionBasis | null {
  if (!section.carrier) return null
  const record = findIntake(normalizeDossier(dossier), section.carrier)
    .find((item) => item.version === section.carrierVersion)
  const relation = record?.relation ?? (section.basis === 'erratum' ? 'erratum' : section.basis === 'correction' ? 'correction' : 'initial')
  // 用卡片当前正文重新算摘要，正文被改动过就核不上。
  const currentDigest = itemDigest({ kind: section.kind, source: section.source, audience: section.audience, body: section.body })
  const verified = Boolean(record &&
    record.items.some((item) => intakeItemKey(item) === section.itemKey && itemDigest(item) === currentDigest))
  return {
    carrier: section.carrier,
    version: section.carrierVersion ?? record?.version ?? 0,
    relation,
    label: `${section.carrier} 第 ${section.carrierVersion ?? record?.version ?? 0} 版 · ${intakeRelationLabels[relation]}`,
    digest: section.digest,
    registeredAt: record?.registeredAt,
    verified,
  }
}

export function addEvidence(dossier: Dossier, kind: EvidenceKind, row: EntryRow, body: string, audience: Audience): Dossier {
  if (!hasReportContent(body, 'review')) throw new Error('证据说明需要可见正文。')
  const fields = evidenceKinds[kind]
  const current = normalizeDossier(dossier)
  const section: Section = {
    id: newId(), kind, source: Number(row.id), title: String(row[fields.title] || `记录 ${row.id}`),
    body, audience, decision: 'pending', digest: itemDigest({ kind, source: Number(row.id), body, audience }),
  }
  return { ...current, sectionList: [...current.sectionList, section] }
}

export function eligibleSections(dossier: Dossier): Section[] {
  return normalizeDossier(dossier).sectionList.filter(section => section.decision === 'accepted' && section.audience === 'public' && hasReportContent(section.body, 'public'))
}

export function issueEdition(dossier: Dossier): Dossier {
  const current = normalizeDossier(dossier)
  const sections = eligibleSections(current)
  if (!sections.length) throw new Error('没有可签发的公开证据。')
  const number = current.sequence + 1
  const edition: Edition = { number, sections: sections.map(section => ({ ...section })), state: 'issued' }
  return { ...current, sequence: number, editions: [...current.editions, edition] }
}

export function archiveEdition(dossier: Dossier, number: number): Dossier {
  const current = normalizeDossier(dossier)
  return {
    ...current,
    editions: current.editions.map(edition => edition.number === number ? { ...edition, state: 'archived' } : edition),
  }
}
