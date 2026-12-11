<template>
  <section class="page intake">
    <header class="page-head">
      <div><h2>报告来件登记</h2><p class="page-desc">查验来件后，将证据补入原报告的复核队列。</p></div>
      <RouterLink to="/dossier">打开报告证据包</RouterLink>
    </header>
    <form @submit.prevent="validate">
      <label>来件 JSON <textarea v-model="input" rows="8" cols="60" @input="staged = null" /></label>
      <button type="button" class="btn" @click="example">填入来件示例</button>
      <button type="button" class="btn" @click="correctionExample">填入更正示例</button>
      <button type="submit" class="btn primary">检查来件</button>
    </form>
    <p role="status">{{ status }}</p>
    <section v-if="staged" aria-label="来件预览">
      <h3>{{ staged.carrier }} · {{ staged.report }}</h3>
      <p v-if="inspection" class="intake-state" data-testid="intake-state">
        <template v-if="inspection.state === 'new'">本来件号尚未登记，可登记为原收件。</template>
        <template v-else-if="inspection.state === 'verbatim'">
          本来件号第 {{ inspection.matchedVersion }} 版已原样登记；本次重投不增加复核材料，也不会重开已采用的版本。
        </template>
        <template v-else>
          同一来件号已有第 {{ inspection.latestVersion }} 版且内容不一致（{{ inspection.changed }} 条有变化，{{ inspection.unchanged }} 条未变），两次交接存在冲突。
        </template>
      </p>
      <article v-for="(item, index) in staged.items" :key="index">
        <h4>{{ evidenceKinds[item.kind].label }} · 来源 {{ item.source }} · {{ item.audience === 'public' ? '拟公开' : '内部复核' }}</h4>
        <DossierContent :body="item.body" audience="review" />
      </article>
      <div v-if="inspection?.state === 'new'" class="intake-actions">
        <button type="button" class="btn primary" @click="register(null)">登记本批来件</button>
      </div>
      <div v-else-if="inspection?.state === 'verbatim'" class="intake-actions">
        <button type="button" class="btn" @click="register(null)">登记本批来件</button>
        <span class="intake-hint">原样重投只会确认已登记，不增加复核材料。</span>
      </div>
      <div v-else-if="inspection?.state === 'conflict'" class="intake-actions">
        <button type="button" class="btn primary" @click="register('update')">作为原来件更正登记</button>
        <button type="button" class="btn" @click="register('erratum')">独立登记为后办勘误</button>
      </div>
    </section>
    <section v-if="registered" aria-label="来件登记结果">
      <h3 v-if="registered.version">{{ registered.carrier }} 第 {{ registered.version }} 版</h3>
      <p>{{ registered.message }}</p>
      <p v-if="lastBasis">本次采用的依据：{{ lastBasis }}</p>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { allRows, listRows } from '@/data/local-store'
import DossierContent from './DossierContent.vue'
import { readIntake, type Intake } from '@/dossier/intake'
import {
  evidenceKinds,
  inspectIntake,
  readDossier,
  registerIntake,
  saveDossier,
} from '@/dossier/records'
import type { IntakeMode, RegisterResult } from '@/dossier/records'

const input = ref('')
const staged = ref<Intake | null>(null)
const status = ref('')
const registered = ref<{ carrier: string; version?: number; message: string } | null>(null)
const lastBasis = ref('')

const inspection = computed(() => staged.value ? inspectIntake(readDossier(staged.value.report), staged.value) : null)

const exampleIntake = (): Intake => ({
  report: 'REPO-0001',
  carrier: 'IN-0912',
  items: [
    { kind: 'indicator', source: 901, audience: 'public', body: '<p>复测备用率 <strong>76%</strong>。</p>' },
    { kind: 'review', source: 901, audience: 'review', body: '<p>复核员补记 <em>需复测</em>。</p>' },
  ],
})

function load(intake: Intake) {
  input.value = JSON.stringify(intake, null, 2)
  staged.value = null
  registered.value = null
  lastBasis.value = ''
  status.value = ''
}

function example() {
  load(exampleIntake())
}

/** 同一来件号、只更正一段说明，其余证据原样保留。 */
function correctionExample() {
  const intake = exampleIntake()
  intake.items[0] = { ...intake.items[0], body: '<p>复测备用率 <strong>78%</strong>，以现场复核记录为准。</p>' }
  load(intake)
}

function validate() {
  staged.value = null
  registered.value = null
  lastBasis.value = ''
  try {
    const intake = readIntake(input.value)
    if (!listRows('report').some(row => row['报告编号'] === intake.report)) throw new Error('没有这份报告。')
    staged.value = intake
    status.value = `已检查 ${intake.items.length} 条来件。`
  } catch (error) {
    status.value = error instanceof Error ? error.message : '来件无法检查。'
  }
}

function basisSummary(result: RegisterResult): string {
  if (result.status !== 'registered') return ''
  const relation = result.dossier.intakes.find((item) => item.carrier === result.carrier && item.version === result.version)?.relation
  if (!relation) return ''
  const label = relation === 'initial' ? '原收件' : relation === 'correction' ? '更正' : '独立勘误'
  const effect = relation === 'erratum'
    ? '原件未处理项仍按原收件办理'
    : result.updated
      ? `未处理项已改用第 ${result.version} 版更正后的正文`
      : '已采用条目未被改写'
  return `${result.carrier} 第 ${result.version} 版 · ${label}（${effect}）`
}

function register(mode: IntakeMode | null) {
  const intake = staged.value
  if (!intake) return
  registered.value = null
  try {
    const sources = allRows()
    const dossier = readDossier(intake.report)
    const result = registerIntake(dossier, intake, sources, mode ?? undefined) as RegisterResult
    if (result.status === 'verbatim') {
      // 原样重投：只回执已登记，不落新卡，也不重开已采用的版本。
      staged.value = null
      status.value = result.message
      return
    }
    if (result.status !== 'registered') {
      status.value = result.message
      return
    }
    saveDossier(intake.report, result.dossier)
    staged.value = null
    status.value = result.message
    registered.value = { carrier: intake.carrier, version: result.version, message: result.message }
    lastBasis.value = basisSummary(result)
  } catch (error) {
    status.value = error instanceof Error ? error.message : '来件登记失败。'
  }
}
</script>

<style scoped>
.intake { display: grid; gap: .8rem; }
.intake label { display: flex; gap: .5rem; align-items: start; margin: .5rem 0; }
.intake textarea { width: min(42rem, 70vw); }
.intake .btn { margin-right: .5rem; }
.intake-state { color: #8a4b00; }
.intake-hint { color: #55606f; align-self: center; }
.intake-actions { display: flex; gap: .5rem; flex-wrap: wrap; align-items: center; }
</style>
