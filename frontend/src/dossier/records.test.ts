// @ts-nocheck
/**
 * 报告来件登记 — 重投、更正与勘误的链路断言。
 *
 * 覆盖：
 *   原样重投不新增复核卡 → inspectIntake / registerIntake
 *   同一来件号两次交接冲突 → inspectIntake.conflict + mode 必选
 *   更正更新未处理项、不重开已采用版本 → registerIntakeUpdate
 *   独立勘误不改原未处理项 → registerIntakeErratum
 *   当次依据可核 → basisForSection
 *   对外签发件保留重点与列表分隔，内阅块级内容不进入公开件 → reportContent
 */

import { beforeEach, describe, expect, it } from 'vitest'
import type { EntryRow } from '@/data/types'
import {
  basisForSection,
  evidenceKinds,
  inspectIntake,
  issueEdition,
  readDossier,
  registerIntake,
  registerIntakeErratum,
  registerIntakeUpdate,
  saveDossier,
} from '@/dossier/records'
import type { Intake } from '@/dossier/intake'
import { hasReportContent, reportContent } from '@/dossier/content'
import { publicEditionDocument } from '@/dossier/edition'

const report = 'REPO-0001'
const carrier = 'IN-0912'

const sources: Record<string, EntryRow[]> = {
  indicator: [{ id: 901, status: '拟稿', pending: true, abnormal: false, 报告编号: report, 指标名称: '临时供电备用率', 当前数值: '76%' }],
  review: [{ id: 901, status: '拟稿', pending: true, abnormal: false, 报告编号: report, 复核意见: '夜间负载可接受', 复核日期: '2026-09-13' }],
}

const intake = (overrides: Partial<Intake> = {}): Intake => ({
  report,
  carrier,
  items: [
    { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>76%</strong>。</p>' },
    { kind: 'review', source: 901, audience: 'review', body: '<p>复核员补记 <em>需复测</em>。</p>' },
  ],
  ...overrides,
})

function localStore() {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
    configurable: true,
  })
}

beforeEach(() => {
  localStore()
})

describe('原样重投', () => {
  it('首次登记为新来件，登记后按来件号留档', () => {
    const before = readDossier(report)
    const inspection = inspectIntake(before, intake())
    expect(inspection.state).toBe('new')

    const result = registerIntakeUpdate(before, intake(), sources)
    expect(result.status).toBe('registered')
    expect(result.added).toBe(2)
    expect(result.dossier.intakes).toHaveLength(1)
    expect(result.dossier.intakes[0]).toMatchObject({ carrier, version: 1, relation: 'initial' })
    expect(result.dossier.sectionList).toHaveLength(2)
    saveDossier(report, result.dossier)
  })

  it('刷新后原样登记：新增 2 张、再登记仍为 2 张', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    expect(first.dossier.sectionList).toHaveLength(2)
    saveDossier(report, first.dossier)

    // 模拟刷新：重新从持久化读回再登记同一份来件
    const reopened = readDossier(report)
    expect(reopened.sectionList).toHaveLength(2)
    const second = registerIntakeUpdate(reopened, intake(), sources)
    expect(second.status).toBe('verbatim')
    expect(second.added).toBe(0)
    expect(second.dossier.sectionList).toHaveLength(2)
    expect(second.dossier.intakes).toHaveLength(1)

    // 第三次重投仍然不增加复核卡
    const third = registerIntake(readDossier(report), intake(), sources)
    expect(third.added).toBe(0)
    expect(third.dossier.sectionList).toHaveLength(2)
    expect(third.dossier.intakes).toHaveLength(1)
  })

  it('原样重投不会重开已经采用的第一版', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    const accepted = { ...first.dossier, sectionList: first.dossier.sectionList.map((item) => ({ ...item, decision: 'accepted' })) }
    const issued = issueEdition(accepted)
    saveDossier(report, issued)

    const reopened = readDossier(report)
    const result = registerIntake(reopened, intake(), sources)
    expect(result.status).toBe('verbatim')
    expect(result.dossier.sectionList.map((item) => item.decision)).toEqual(['accepted', 'accepted'])
    expect(result.dossier.editions.map((item) => item.number)).toEqual([1])
  })
})

describe('同一来件号两次交接冲突', () => {
  it('内容不一致且未指定登记性质时报告冲突，不改动材料', () => {
    const initial = registerIntakeUpdate(readDossier(report), intake(), sources)
    saveDossier(report, initial.dossier)

    const corrected = intake({
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>78%</strong>。</p>' },
        intake().items[1],
      ],
    })
    const result = registerIntake(readDossier(report), corrected, sources)
    expect(result.status).toBe('conflict')
    expect(result.added).toBe(0)
    expect(result.dossier.sectionList).toHaveLength(2)
    expect(result.latestVersion).toBe(1)

    const inspection = inspectIntake(readDossier(report), corrected)
    expect(inspection.state).toBe('conflict')
    expect(inspection.changed).toBe(1)
    expect(inspection.unchanged).toBe(1)
  })
})

describe('作为原来件更正登记', () => {
  it('复核人已定更正为更新凭据：未处理项据更正后的来件办', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    saveDossier(report, first.dossier)

    const corrected = intake({
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>78%</strong>。</p>' },
        intake().items[1],
      ],
    })
    const result = registerIntakeUpdate(readDossier(report), corrected, sources)
    expect(result.status).toBe('registered')
    expect(result.updated).toBe(1)
    expect(result.added).toBe(0)
    expect(result.version).toBe(2)
    expect(result.dossier.intakes[1]).toMatchObject({ version: 2, relation: 'correction' })

    const pending = result.dossier.sectionList.filter((item) => item.decision === 'pending')
    expect(pending).toHaveLength(2)
    const indicator = pending.find((item) => item.kind === 'indicator')
    // 未处理项按第 2 版更正正文办理，其余证据不变
    expect(indicator.body).toContain('78%')
    expect(indicator.carrierVersion).toBe(2)
    expect(indicator.basis).toBe('correction')
    const reviewItem = pending.find((item) => item.kind === 'review')
    expect(reviewItem.body).toBe(intake().items[1].body)
    expect(reviewItem.carrierVersion).toBe(1)

    // 依据可核：正文摘要与版本记录一致
    const basis = basisForSection(result.dossier, indicator)
    expect(basis.verified).toBe(true)
    expect(basis.version).toBe(2)
    expect(basis.relation).toBe('correction')
  })

  it('不重开已经采用的第一版；已采用条目另建更正卡', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    const acceptedFirst = { ...first.dossier, sectionList: first.dossier.sectionList.map((item) => ({ ...item, decision: 'accepted' })) }
    const issued = issueEdition(acceptedFirst)
    saveDossier(report, issued)

    const corrected = intake({
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>78%</strong>。</p>' },
        intake().items[1],
      ],
    })
    const result = registerIntakeUpdate(readDossier(report), corrected, sources)
    expect(result.dossier.editions).toHaveLength(1)
    expect(result.dossier.editions[0].sections[0].body).toContain('76%')

    const original = result.dossier.sectionList.find((item) => item.kind === 'indicator' && item.decision === 'accepted')
    expect(original.carrierVersion).toBe(1)
    expect(original.body).toContain('76%')

    const correctionCard = result.dossier.sectionList.find((item) => item.basis === 'correction' && item.kind === 'indicator')
    expect(correctionCard.decision).toBe('pending')
    expect(correctionCard.body).toContain('78%')
    expect(correctionCard.carrierVersion).toBe(2)
  })

  it('按来件号留档不会让原待办提交时误取最新正文', () => {
    // 独立勘误登记后，原件未处理项仍保持第 1 版依据
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    saveDossier(report, first.dossier)
    const corrected = intake({
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>78%</strong>。</p>' },
        intake().items[1],
      ],
    })
    const erratum = registerIntakeErratum(readDossier(report), corrected, sources)
    saveDossier(report, erratum.dossier)

    const pendingOriginal = readDossier(report).sectionList.find((item) => item.kind === 'indicator' && item.decision === 'pending' && item.carrierVersion === 1)
    expect(pendingOriginal.body).toContain('76%')
    const basis = basisForSection(readDossier(report), pendingOriginal)
    expect(basis.version).toBe(1)
    expect(basis.verified).toBe(true)

    // 勘误单独建卡；把勘误收讫也不会让原件待办取到 78%
    const erratumCard = readDossier(report).sectionList.find((item) => item.basis === 'erratum')
    expect(erratumCard.body).toContain('78%')
    expect(erratumCard.decision).toBe('pending')
  })

  it('当次实际采用的依据可核：正文被改动过的卡片会被标为不一致', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    const tampered = {
      ...first.dossier,
      sectionList: first.dossier.sectionList.map((item) =>
        item.kind === 'indicator' ? { ...item, body: '<p>复测备用率 <strong>80%</strong>。</p>' } : item,
      ),
    }
    const basis = basisForSection(tampered, tampered.sectionList[0])
    expect(basis.version).toBe(1)
    expect(basis.verified).toBe(false)
  })
})

describe('独立登记为后办勘误', () => {
  it('原来件未处理项仍按原收件办理，勘误另有待办', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    saveDossier(report, first.dossier)

    const corrected = intake({
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>78%</strong>。</p>' },
        intake().items[1],
      ],
    })
    const result = registerIntakeErratum(readDossier(report), corrected, sources)
    expect(result.status).toBe('registered')
    expect(result.added).toBe(1)
    expect(result.updated).toBe(0)
    expect(result.dossier.intakes[1]).toMatchObject({ version: 2, relation: 'erratum' })

    const originalIndicator = result.dossier.sectionList.find((item) => item.kind === 'indicator' && item.carrierVersion === 1)
    expect(originalIndicator.body).toContain('76%')
    expect(originalIndicator.basis).toBe('initial')

    const erratumCard = result.dossier.sectionList.find((item) => item.basis === 'erratum')
    expect(erratumCard.body).toContain('78%')
    expect(erratumCard.decision).toBe('pending')
  })

  it('原接办人不能拿勘误收讫直接完结原未处理项', () => {
    const first = registerIntakeUpdate(readDossier(report), intake(), sources)
    saveDossier(report, first.dossier)

    const corrected = intake({
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>78%</strong>。</p>' },
        intake().items[1],
      ],
    })
    const result = registerIntakeErratum(readDossier(report), corrected, sources)

    // 确认勘误收讫只影响勘误卡本身，原未处理项仍在待办
    const acknowledged = {
      ...result.dossier,
      sectionList: result.dossier.sectionList.map((item) =>
        item.basis === 'erratum' ? { ...item, decision: 'accepted' } : item,
      ),
    }
    const stillPending = acknowledged.sectionList.filter((item) => item.carrierVersion === 1 && item.decision === 'pending')
    expect(stillPending.map((item) => item.kind).sort()).toEqual(['indicator', 'review'])
  })
})

describe('对外签发件内容范围', () => {
  it('公开副本保留获准重点和正常列表分隔', () => {
    const markup = '<p>结论 <strong>尚可</strong>，<em>需留意</em></p><ul><li>第一条</li><li>第二条</li></ul>'
    expect(reportContent(markup, 'public').querySelectorAll('strong, em, ul, li')).toHaveLength(5)
    expect(hasReportContent(markup, 'public')).toBe(true)
  })

  it('内阅块级引用仍只在复核可见，且其正文不进入公开件', () => {
    const markup = '<p>结论</p><blockquote>内部争议记录</blockquote>'
    expect(reportContent(markup, 'review').querySelector('blockquote')).not.toBeNull()
    const published = reportContent(markup, 'public')
    expect(published.querySelector('blockquote')).toBeNull()
    expect(published.textContent).not.toContain('内部争议记录')
  })

  it('签发件导出保留列表分隔并剔除内阅块级内容', () => {
    const source: Intake = {
      report,
      carrier: 'IN-0913',
      items: [
        { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>76%</strong></p><ul><li>第一条</li><li>第二条</li></ul><blockquote>内部争议记录</blockquote>' },
      ],
    }
    const dossier = registerIntakeUpdate(readDossier(report), source, sources).dossier
    const accepted = {
      ...dossier,
      sectionList: dossier.sectionList.map((item) => ({ ...item, decision: 'accepted' })),
    }
    const edition = issueEdition(accepted).editions[0]
    const document = publicEditionDocument(report, edition)
    expect(document).toContain('<strong>76%</strong>')
    expect(document).toContain('<li>第一条</li>')
    expect(document).toContain('<li>第二条</li>')
    expect(document).not.toContain('<blockquote>')
  })

  it('证据类型清单覆盖来件可用的业务模块', () => {
    expect(evidenceKinds.indicator.label).toBe('指标采集')
    expect(Object.keys(evidenceKinds)).toContain('handover')
  })
})
