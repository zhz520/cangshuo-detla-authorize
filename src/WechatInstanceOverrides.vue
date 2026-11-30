<template>
  <section class="instance-overrides">
    <div class="section-head">
      <div class="filter-bar">
        <el-input
          v-model="search"
          clearable
          aria-label="搜索实例专属方案"
          placeholder="搜索客户、实例名、租户 ID、域名"
          class="filter-search"
        />
        <el-checkbox v-model="onlyConfigured">仅看已配置专属方案</el-checkbox>
        <span class="muted">共 {{ filteredInstances.length }} / {{ instances.length }} 个实例</span>
      </div>
      <div class="scheme-actions">
        <el-button :loading="loading" @click="loadList">刷新实例</el-button>
      </div>
    </div>

    <div v-if="listError" class="instance-error" role="alert">
      <span>{{ listError }}</span>
      <el-button size="small" @click="loadList">重试</el-button>
    </div>

    <div class="mobile-data-list">
      <article v-for="inst in filteredInstances" :key="inst.instanceId" class="mobile-data-card">
        <header>
          <div>
            <strong>{{ inst.instanceName }}</strong>
            <small>{{ inst.customerName }} · {{ inst.projectName }}</small>
          </div>
          <el-tag :type="inst.schemeCount ? 'warning' : 'info'" size="small">
            {{ inst.schemeCount ? `${inst.schemeCount} 条覆盖 · r${inst.revision}` : '继承产品方案' }}
          </el-tag>
        </header>
        <dl>
          <div><dt>运行时租户</dt><dd>{{ inst.runtimeTenantId || '未登记' }}</dd></div>
          <div><dt>项目状态</dt><dd>{{ inst.active ? '有效' : '已停用' }}</dd></div>
          <div><dt>授权域名</dt><dd>{{ (inst.domains || []).join('、') || '—' }}</dd></div>
          <div v-if="inst.schemes.length"><dt>专属场景</dt><dd>{{ inst.schemes.map(s => scopeLabel(s)).join('、') }}</dd></div>
        </dl>
        <footer>
          <el-button size="small" @click="openEffective(inst)">生效预览</el-button>
          <el-button size="small" type="primary" @click="openDrawer(inst)">管理专属方案</el-button>
        </footer>
      </article>
      <el-empty v-if="!loading && !filteredInstances.length" description="没有匹配的电竞实例" />
    </div>

    <el-table v-loading="loading" :data="filteredInstances" row-key="instanceId" stripe class="desktop-only-table" empty-text="没有匹配的电竞实例">
      <el-table-column label="客户 / 实例" min-width="190">
        <template #default="{ row }">
          <strong>{{ row.instanceName }}</strong>
          <div class="sub-line">{{ row.customerName }} · {{ row.projectName }}</div>
        </template>
      </el-table-column>
      <el-table-column label="运行时租户" width="120">
        <template #default="{ row }">
          <code v-if="row.runtimeTenantId">{{ row.runtimeTenantId }}</code>
          <span v-else class="muted">未登记</span>
        </template>
      </el-table-column>
      <el-table-column label="授权域名" min-width="200">
        <template #default="{ row }">
          <span class="sub-line">{{ (row.domains || []).join('、') || '—' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="专属配置" min-width="220">
        <template #default="{ row }">
          <template v-if="row.schemeCount">
            <el-tag type="warning" size="small">{{ row.schemeCount }} 条 · r{{ row.revision }}</el-tag>
            <div class="sub-line">{{ row.schemes.map(s => scopeLabel(s)).join(' · ') }}</div>
          </template>
          <el-tag v-else type="info" size="small">继承产品方案</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="项目状态" width="95">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small">{{ row.active ? '有效' : '已停用' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="最近更新" width="165">
        <template #default="{ row }">{{ formatTime(row.updatedAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="190" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openDrawer(row)">管理专属方案</el-button>
          <el-button link @click="openEffective(row)">生效预览</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-drawer
      v-model="drawerOpen"
      :title="activeInstance ? `实例专属方案 · ${activeInstance.instanceName}` : '实例专属方案'"
      size="min(780px, 96vw)"
      append-to-body
      destroy-on-close
    >
      <div v-if="activeInstance" class="drawer-body">
        <div class="instance-meta-card">
          <div>
            <strong>{{ activeInstance.customerName }} / {{ activeInstance.instanceName }}</strong>
            <div class="sub-line">
              实例 UUID: <code>{{ activeInstance.instanceId }}</code>
              <template v-if="activeInstance.runtimeTenantId"> · 租户 <code>{{ activeInstance.runtimeTenantId }}</code></template>
              · 当前修订版 <code>r{{ draftRevision }}</code>
            </div>
            <div class="sub-line">域名：{{ (activeInstance.domains || []).join('、') || '—' }}</div>
          </div>
          <el-tag v-if="dirty" type="warning" size="small">有未保存修改</el-tag>
          <el-tag v-else :type="activeInstance.active ? 'success' : 'info'" size="small">
            {{ activeInstance.active ? '已同步基线' : '项目已停用（只读）' }}
          </el-tag>
        </div>

        <el-alert
          v-if="!activeInstance.active"
          title="该项目当前非有效状态，无法保存或签发实例专属方案。"
          type="warning"
          :closable="false"
          show-icon
        />

        <div class="drawer-toolbar">
          <div class="drawer-toolbar-left">
            <el-button type="primary" :disabled="!activeInstance.active" @click="openSchemeDialog()">新增专属方案</el-button>
            <el-button :disabled="!activeInstance.active" @click="openApprovalPresetDialog">一键添加审批通过 (52838)</el-button>
          </div>
          <div class="drawer-toolbar-right">
            <el-button v-if="dirty" @click="resetDraft">撤销本地改动</el-button>
            <el-button type="danger" plain :disabled="!activeInstance.active || !draftSchemes.length" @click="clearAllDraft">清空全部</el-button>
          </div>
        </div>

        <el-table v-loading="drawerLoading" :data="draftSchemes" row-key="_key" stripe empty-text="当前未配置实例专属方案，客户端将使用产品方案。">
          <el-table-column label="角色" width="84">
            <template #default="{ row }">{{ ROLE_LABELS[row.role] || row.role }}</template>
          </el-table-column>
          <el-table-column label="场景" width="120">
            <template #default="{ row }">{{ INSTANCE_SCENARIO_LABELS[row.scenario] || row.scenario }}</template>
          </el-table-column>
          <el-table-column label="方案名称 / 短编号" min-width="190">
            <template #default="{ row }">
              <strong>{{ row.name }}</strong>
              <div class="sub-line">短编号 <code>{{ row.templateIdShort }}</code> · {{ row.templateHint }}</div>
            </template>
          </el-table-column>
          <el-table-column label="关键词与数据源" min-width="200">
            <template #default="{ row }">
              <span class="sub-line">{{ (row.fieldSuggestions || []).map(f => `${f.label}(${f.type})`).join(' · ') }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="175" fixed="right">
            <template #default="{ row, $index }">
              <el-button link type="primary" :disabled="!activeInstance.active" @click="openSchemeDialog(row, $index)">编辑</el-button>
              <el-button link type="primary" :disabled="!activeInstance.active" @click="copyDraftScheme(row)">复制</el-button>
              <el-button link type="danger" :disabled="!activeInstance.active" @click="removeDraftScheme($index)">移除</el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <template #footer>
        <div class="drawer-footer">
          <span class="muted">变更将在确认授权域名并保存后签发给该实例</span>
          <div>
            <el-button @click="drawerOpen = false">关闭</el-button>
            <el-button type="primary" :disabled="!activeInstance?.active || !dirty || saving" @click="openConfirmDialog">
              保存并签发到该实例
            </el-button>
          </div>
        </div>
      </template>
    </el-drawer>

    <el-dialog
      v-model="schemeDialogOpen"
      :title="editingIndex >= 0 ? '编辑实例专属方案' : '新增实例专属方案'"
      width="min(720px, 96vw)"
      append-to-body
      align-center
      destroy-on-close
    >
      <el-form label-position="top" class="scheme-form">
        <div class="form-grid three">
          <el-form-item label="接收角色">
            <el-select v-model="schemeForm.role">
              <el-option v-for="(label, value) in ROLE_LABELS" :key="value" :label="label" :value="value" :disabled="!wechatRoleApplies('detla', value, schemeForm.scenario)" />
            </el-select>
          </el-form-item>
          <el-form-item label="业务场景">
            <el-select v-model="schemeForm.scenario" @change="onScenarioChange">
              <el-option v-for="(label, value) in INSTANCE_SCENARIO_LABELS" :key="value" :label="label" :value="value" :disabled="!wechatRoleApplies('detla', schemeForm.role, value)" />
            </el-select>
          </el-form-item>
          <el-form-item label="标准模板库短编号">
            <el-input v-model="schemeForm.templateIdShort" maxlength="128" placeholder="例如 52838 或 TMxxx" />
          </el-form-item>
        </div>
        <div class="form-grid">
          <el-form-item label="方案名称">
            <el-input v-model="schemeForm.name" maxlength="80" placeholder="例如：管理员 · 人员录入审批通过" />
          </el-form-item>
          <el-form-item label="微信模板标题">
            <el-input v-model="schemeForm.templateHint" maxlength="160" placeholder="对应微信模板库实际标题" />
          </el-form-item>
        </div>

        <fieldset class="library-keywords">
          <legend>
            标准库关键词（按选用顺序）
            <span class="inline-helpers">
              <el-button text size="small" @click="fillRecommendedFields">填充推荐字段</el-button>
            </span>
          </legend>
          <div v-for="(_, index) in schemeForm.keywordNames" :key="index" class="keyword-row">
            <el-input v-model="schemeForm.keywordNames[index]" maxlength="64" :aria-label="'实例关键词 ' + (index + 1)">
              <template #prepend>{{ index + 1 }}</template>
            </el-input>
            <el-button text :disabled="index === 0" @click="moveKeyword(index, -1)">上移</el-button>
            <el-button text :disabled="index === schemeForm.keywordNames.length - 1" @click="moveKeyword(index, 1)">下移</el-button>
            <el-button text type="danger" @click="schemeForm.keywordNames.splice(index, 1)">移除</el-button>
          </div>
          <el-button plain size="small" :disabled="schemeForm.keywordNames.length >= 20" @click="schemeForm.keywordNames.push('')">添加关键词</el-button>
        </fieldset>

        <div class="field-heading">
          <span>字段映射</span>
          <small>实例专属方案统一使用语义映射；入驻审批通过须映射 审批人(approvalOperator/thing) 和 审批时间(approvalTime/time)。</small>
        </div>
        <div v-for="(field, index) in schemeForm.fieldSuggestions" :key="index" class="field-row semantic">
          <el-select v-model="field.label" placeholder="选择已选关键词" :aria-label="'实例映射关键词 ' + (index + 1)">
            <el-option v-for="name in schemeForm.keywordNames.filter(n => n.trim())" :key="name" :label="name.trim()" :value="name.trim()" />
          </el-select>
          <el-select v-model="field.type" placeholder="微信类型" :aria-label="'实例微信类型 ' + (index + 1)">
            <el-option v-for="t in types" :key="t" :value="t" :label="t" />
          </el-select>
          <el-select v-model="field.source" filterable placeholder="选择或搜索数据源" :aria-label="'实例数据源 ' + (index + 1)">
            <el-option-group v-for="group in sourceGroups" :key="group.name" :label="group.name">
              <el-option v-for="item in group.items" :key="item.source" :value="item.source" :label="item.label + ' · ' + item.source" />
            </el-option-group>
          </el-select>
          <div class="field-row-ops">
            <el-button text :disabled="index === 0" @click="moveSuggestion(index, -1)">上移</el-button>
            <el-button text :disabled="index === schemeForm.fieldSuggestions.length - 1" @click="moveSuggestion(index, 1)">下移</el-button>
            <el-button text type="danger" @click="schemeForm.fieldSuggestions.splice(index, 1)">删除</el-button>
          </div>
        </div>
        <el-button plain size="small" :disabled="schemeForm.fieldSuggestions.length >= 20" @click="schemeForm.fieldSuggestions.push({ label: '', type: '', source: '' })">添加字段</el-button>

        <el-form-item label="优先展示字段（选填）" class="priority-item">
          <el-select v-model="schemeForm.priorityDisplaySource" :empty-values="[null, undefined]">
            <el-option label="不指定" value="" />
            <el-option
              v-for="source in priorityOptions"
              :key="source"
              :value="source"
              :label="(SOURCE_LABELS.get(source) || source) + ' · ' + source"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="schemeDialogOpen = false">取消</el-button>
        <el-button type="primary" @click="applySchemeToDraft">加入变更清单</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="approvalPresetOpen" title="一键添加审批通过模板 (52838)" width="min(460px, 94vw)" append-to-body align-center destroy-on-close>
      <p class="muted">为所选角色生成标准模板 <code>52838</code>（审批人 → <code>approvalOperator</code>、审批时间 → <code>approvalTime</code>），已存在的角色将跳过。</p>
      <el-checkbox-group v-model="approvalPresetRoles" class="preset-role-group">
        <el-checkbox value="ADMIN">管理员</el-checkbox>
        <el-checkbox value="CS">客服</el-checkbox>
        <el-checkbox value="PLAYER">打手</el-checkbox>
      </el-checkbox-group>
      <template #footer>
        <el-button @click="approvalPresetOpen = false">取消</el-button>
        <el-button type="primary" :disabled="!approvalPresetRoles.length" @click="confirmApprovalPreset">添加到草稿</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="confirmDialogOpen" title="确认签发实例专属方案" width="min(500px, 94vw)" append-to-body align-center destroy-on-close>
      <p>即将把当前 <strong>{{ draftSchemes.length }} 条</strong> 实例专属方案写入 <strong>{{ activeInstance?.instanceName }}</strong>（修订版 r{{ draftRevision }} → r{{ draftRevision + 1 }}）。</p>
      <p class="muted">变更摘要：新增 {{ changeSummary.added }} 条，修改 {{ changeSummary.modified }} 条，移除 {{ changeSummary.removed }} 条。</p>
      <el-form label-position="top">
        <el-form-item label="请选择该实例的授权域名以确认">
          <el-select v-model="confirmDomain" placeholder="选择确认域名">
            <el-option v-for="domain in activeInstance?.domains || []" :key="domain" :label="domain" :value="domain" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="confirmDialogOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!confirmDomain" @click="commitInstanceSchemes">确认保存并签发</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="effectiveOpen" :title="effectiveData ? `最终生效方案 · ${effectiveData.effective.length} 条` : '最终生效方案'" width="min(840px, 96vw)" append-to-body align-center destroy-on-close>
      <div v-loading="effectiveLoading">
        <template v-if="effectiveData">
          <div class="filter-bar effective-filter">
            <el-select v-model="effectiveRole" clearable placeholder="全部角色" style="width: 130px">
              <el-option v-for="(label, value) in ROLE_LABELS" :key="value" :label="label" :value="value" />
            </el-select>
            <el-input v-model="effectiveSearch" clearable placeholder="搜索场景、名称、短编号" style="width: 240px" />
          </div>
          <el-table :data="filteredEffective" row-key="id" size="small" stripe max-height="460">
            <el-table-column label="来源" width="108">
              <template #default="{ row }">
                <el-tag :type="ORIGIN_TAG_TYPES[row.effectiveOrigin] || 'info'" size="small">{{ ORIGIN_LABELS[row.effectiveOrigin] || row.effectiveOrigin }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="角色" width="80"><template #default="{ row }">{{ ROLE_LABELS[row.role] || row.role }}</template></el-table-column>
            <el-table-column label="场景" width="120"><template #default="{ row }">{{ INSTANCE_SCENARIO_LABELS[row.scenario] || row.scenario }}</template></el-table-column>
            <el-table-column prop="name" label="方案名称" min-width="170" />
            <el-table-column label="短编号" width="100"><template #default="{ row }"><code>{{ row.templateIdShort || '—' }}</code></template></el-table-column>
            <el-table-column label="字段" min-width="190"><template #default="{ row }"><span class="sub-line">{{ formatSchemeFieldsSummary(row) }}</span></template></el-table-column>
          </el-table>
        </template>
      </div>
      <template #footer>
        <el-button @click="effectiveOpen = false">关闭</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import sourceCatalog from '../server/wechat-notification-sources.json'
import { semanticPlan, types, uniqueMappedSources } from '../server/wechat-semantic-plan.mjs'
import { defaultWechatTemplateRows, wechatRoleApplies } from '../server/wechat-template-defaults.mjs'
import {
  ROLE_LABELS,
  INSTANCE_SCENARIO_LABELS,
  ORIGIN_LABELS,
  ORIGIN_TAG_TYPES,
  SOURCE_LABELS,
  buildApprovalPresetScheme,
  buildGroupedSources,
  formatSchemeFieldsSummary,
  formatTime
} from './wechat-template-helpers.js'

const props = defineProps({ api: { type: Function, required: true } })
const emit = defineEmits(['updated'])

const instances = ref([])
const loading = ref(false)
const listError = ref('')
const search = ref('')
const onlyConfigured = ref(false)

const drawerOpen = ref(false)
const drawerLoading = ref(false)
const activeInstance = ref(null)
const baselineSchemes = ref([])
const draftSchemes = ref([])
const draftRevision = ref(0)

const schemeDialogOpen = ref(false)
const editingIndex = ref(-1)
const schemeForm = reactive({
  role: 'ADMIN',
  scenario: 'new_order',
  name: '',
  templateHint: '',
  templateIdShort: '',
  keywordNames: [],
  fieldSuggestions: [],
  priorityDisplaySource: ''
})

const approvalPresetOpen = ref(false)
const approvalPresetRoles = ref(['ADMIN', 'CS', 'PLAYER'])

const confirmDialogOpen = ref(false)
const confirmDomain = ref('')
const saving = ref(false)

const effectiveOpen = ref(false)
const effectiveLoading = ref(false)
const effectiveData = ref(null)
const effectiveRole = ref('')
const effectiveSearch = ref('')

let keySeq = 0
const nextKey = () => `inst_scheme_${++keySeq}`
const scopeKey = item => `${item.role}:${item.scenario}`
const scopeLabel = item => `${ROLE_LABELS[item.role] || item.role}·${INSTANCE_SCENARIO_LABELS[item.scenario] || item.scenario}`

function normalizeDraftItem(item) {
  return {
    _key: item._key || nextKey(),
    role: item.role,
    scenario: item.scenario,
    name: item.name,
    templateHint: item.templateHint || '',
    templateIdShort: item.templateIdShort || '',
    keywordNames: [...(item.keywordNames || [])],
    fieldSuggestions: (item.fieldSuggestions || []).map(f => ({ label: f.label, type: f.type, source: f.source })),
    priorityDisplaySource: item.priorityDisplaySource || ''
  }
}

function stripForCompare(list) {
  return [...list]
    .map(({ role, scenario, name, templateHint, templateIdShort, keywordNames, fieldSuggestions, priorityDisplaySource }) => ({
      role, scenario, name, templateHint, templateIdShort, keywordNames, fieldSuggestions, priorityDisplaySource: priorityDisplaySource || ''
    }))
    .sort((a, b) => scopeKey(a).localeCompare(scopeKey(b)))
}

const dirty = computed(() => JSON.stringify(stripForCompare(draftSchemes.value)) !== JSON.stringify(stripForCompare(baselineSchemes.value)))

const changeSummary = computed(() => {
  const prev = new Map(stripForCompare(baselineSchemes.value).map(s => [scopeKey(s), JSON.stringify(s)]))
  const next = new Map(stripForCompare(draftSchemes.value).map(s => [scopeKey(s), JSON.stringify(s)]))
  let added = 0, modified = 0, removed = 0
  for (const [k, v] of next) {
    if (!prev.has(k)) added++
    else if (prev.get(k) !== v) modified++
  }
  for (const k of prev.keys()) if (!next.has(k)) removed++
  return { added, modified, removed }
})

const filteredInstances = computed(() => {
  const q = search.value.trim().toLowerCase()
  return instances.value.filter(inst => {
    if (onlyConfigured.value && !inst.schemeCount) return false
    if (!q) return true
    const haystack = [
      inst.instanceName,
      inst.instanceId,
      inst.customerName,
      inst.projectName,
      inst.runtimeTenantId,
      ...(inst.domains || []),
      ...(inst.schemes || []).map(s => `${s.name} ${s.templateIdShort} ${scopeLabel(s)}`)
    ].filter(Boolean).join(' ').toLowerCase()
    return haystack.includes(q)
  })
})

const priorityOptions = computed(() => uniqueMappedSources(schemeForm.fieldSuggestions.map(f => (f.source || '').trim())))
watch(priorityOptions, options => {
  if (!options.includes(schemeForm.priorityDisplaySource)) schemeForm.priorityDisplaySource = ''
})

const sourceGroups = computed(() => buildGroupedSources('detla', schemeForm.role, schemeForm.scenario))

const filteredEffective = computed(() => {
  const list = effectiveData.value?.effective || []
  const q = effectiveSearch.value.trim().toLowerCase()
  return list.filter(row => {
    if (effectiveRole.value && row.role !== effectiveRole.value) return false
    if (!q) return true
    return [row.name, row.templateIdShort, ROLE_LABELS[row.role], INSTANCE_SCENARIO_LABELS[row.scenario], formatSchemeFieldsSummary(row)]
      .filter(Boolean).join(' ').toLowerCase().includes(q)
  })
})

async function loadList() {
  loading.value = true
  listError.value = ''
  try {
    const rows = await props.api('/wechat-template-instances')
    instances.value = rows
    emit('updated', rows)
  } catch (error) {
    listError.value = error?.message || '实例列表加载失败'
  } finally {
    loading.value = false
  }
}

async function openDrawer(inst) {
  activeInstance.value = inst
  drawerOpen.value = true
  drawerLoading.value = true
  try {
    const fresh = await props.api(`/wechat-template-instances/${inst.instanceId}`)
    draftRevision.value = fresh.revision
    const normalized = (fresh.schemes || []).map(normalizeDraftItem)
    baselineSchemes.value = normalized.map(normalizeDraftItem)
    draftSchemes.value = normalized.map(normalizeDraftItem)
  } catch (error) {
    ElMessage.error(error?.message || '实例专属方案读取失败')
  } finally {
    drawerLoading.value = false
  }
}

function resetDraft() {
  draftSchemes.value = baselineSchemes.value.map(normalizeDraftItem)
}

async function clearAllDraft() {
  try {
    await ElMessageBox.confirm('确认清空当前草稿列表？清空后需点击「保存并签发到该实例」才会在服务端生效。', '清空专属方案', {
      type: 'warning',
      confirmButtonText: '确认清空',
      cancelButtonText: '取消'
    })
    draftSchemes.value = []
  } catch {}
}

function onScenarioChange(scenario) {
  if (!wechatRoleApplies('detla', schemeForm.role, scenario)) schemeForm.role = 'ADMIN'
}

function openSchemeDialog(row = null, index = -1) {
  editingIndex.value = index
  if (row) {
    Object.assign(schemeForm, {
      role: row.role,
      scenario: row.scenario,
      name: row.name,
      templateHint: row.templateHint || '',
      templateIdShort: row.templateIdShort || '',
      keywordNames: [...(row.keywordNames || [])],
      fieldSuggestions: (row.fieldSuggestions || []).map(f => ({ ...f })),
      priorityDisplaySource: row.priorityDisplaySource || ''
    })
  } else {
    Object.assign(schemeForm, {
      role: 'ADMIN',
      scenario: 'new_order',
      name: '',
      templateHint: '',
      templateIdShort: '',
      keywordNames: [],
      fieldSuggestions: [{ label: '', type: '', source: '' }],
      priorityDisplaySource: ''
    })
  }
  schemeDialogOpen.value = true
}

function copyDraftScheme(row) {
  openSchemeDialog(row, -1)
  schemeForm.name = `${row.name.slice(0, 74)}（副本）`
}

function removeDraftScheme(index) {
  draftSchemes.value.splice(index, 1)
}

function moveKeyword(index, offset) {
  const [name] = schemeForm.keywordNames.splice(index, 1)
  schemeForm.keywordNames.splice(index + offset, 0, name)
}

function moveSuggestion(index, offset) {
  const [item] = schemeForm.fieldSuggestions.splice(index, 1)
  schemeForm.fieldSuggestions.splice(index + offset, 0, item)
}

function fillRecommendedFields() {
  if (schemeForm.scenario === 'staff_approved') {
    const preset = buildApprovalPresetScheme(schemeForm.role === 'USER' ? 'ADMIN' : schemeForm.role)
    schemeForm.name ||= preset.name
    schemeForm.templateHint ||= preset.templateHint
    schemeForm.templateIdShort ||= preset.templateIdShort
    schemeForm.keywordNames = [...preset.keywordNames]
    schemeForm.fieldSuggestions = preset.fieldSuggestions.map(f => ({ ...f }))
    return
  }
  const match = defaultWechatTemplateRows({ id: 'detla', name: '电竞业务系统' }).find(
    r => r.role === schemeForm.role && r.scenario === schemeForm.scenario
  )
  if (!match) return ElMessage.info('当前场景暂无默认推荐字段')
  schemeForm.name ||= match.name
  schemeForm.templateHint ||= match.template_hint
  schemeForm.keywordNames = match.fieldSuggestions.map(f => f.label)
  schemeForm.fieldSuggestions = match.fieldSuggestions.map(({ label, type, source }) => ({ label, type, source }))
}

function applySchemeToDraft() {
  if (!schemeForm.name.trim()) return ElMessage.warning('请填写方案名称')
  if (!schemeForm.templateHint.trim()) return ElMessage.warning('请填写微信模板标题')
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(schemeForm.templateIdShort.trim())) return ElMessage.warning('请填写合法的模板库短编号')
  const keywordNames = schemeForm.keywordNames.map(k => k.trim())
  let suggestions
  try {
    suggestions = semanticPlan(
      keywordNames,
      schemeForm.fieldSuggestions.map(({ label, type, source }) => ({ label: (label || '').trim(), type, source })),
      sourceCatalog
    )
  } catch (error) {
    return ElMessage.warning(error?.message || '字段映射校验失败')
  }
  if (schemeForm.scenario === 'staff_approved') {
    if (
      schemeForm.role === 'USER' ||
      suggestions.length !== 2 ||
      !suggestions.some(s => s.label === '审批人' && s.source === 'approvalOperator' && s.type === 'thing') ||
      !suggestions.some(s => s.label === '审批时间' && s.source === 'approvalTime' && s.type === 'time')
    ) {
      return ElMessage.warning('入驻审批通过仅支持管理员/客服/打手，且须包含 审批人(thing/approvalOperator) 和 审批时间(time/approvalTime)')
    }
  } else if (schemeForm.templateIdShort.trim() === '52838' || suggestions.some(s => ['approvalOperator', 'approvalTime'].includes(s.source))) {
    return ElMessage.warning('审批通过模板 52838 仅可用于「入驻审批通过」场景')
  }
  const entry = normalizeDraftItem({
    _key: editingIndex.value >= 0 ? draftSchemes.value[editingIndex.value]._key : nextKey(),
    role: schemeForm.role,
    scenario: schemeForm.scenario,
    name: schemeForm.name.trim(),
    templateHint: schemeForm.templateHint.trim(),
    templateIdShort: schemeForm.templateIdShort.trim(),
    keywordNames,
    fieldSuggestions: suggestions,
    priorityDisplaySource: schemeForm.priorityDisplaySource || ''
  })
  const conflictIdx = draftSchemes.value.findIndex((s, i) => i !== editingIndex.value && scopeKey(s) === scopeKey(entry))
  if (conflictIdx >= 0) return ElMessage.warning('同一实例下不能重复添加相同角色和场景的专属方案')
  if (editingIndex.value >= 0) draftSchemes.value.splice(editingIndex.value, 1, entry)
  else draftSchemes.value.push(entry)
  schemeDialogOpen.value = false
}

function openApprovalPresetDialog() {
  approvalPresetRoles.value = ['ADMIN', 'CS', 'PLAYER']
  approvalPresetOpen.value = true
}

function confirmApprovalPreset() {
  const existing = new Set(draftSchemes.value.map(scopeKey))
  let added = 0
  for (const role of approvalPresetRoles.value) {
    const item = buildApprovalPresetScheme(role)
    if (existing.has(scopeKey(item))) continue
    draftSchemes.value.push(normalizeDraftItem(item))
    added++
  }
  approvalPresetOpen.value = false
  ElMessage.success(added ? `已加入 ${added} 条审批通过方案，请点击「保存并签发到该实例」生效` : '所选角色均已在草稿列表中')
}

function openConfirmDialog() {
  confirmDomain.value = activeInstance.value?.domains?.[0] || ''
  confirmDialogOpen.value = true
}

async function commitInstanceSchemes() {
  if (saving.value || !activeInstance.value || !confirmDomain.value) return
  saving.value = true
  try {
    const payload = {
      expectedRevision: draftRevision.value,
      confirmDomain: confirmDomain.value,
      schemes: draftSchemes.value.map(({ _key, ...rest }) => rest)
    }
    const result = await props.api(`/wechat-template-instances/${activeInstance.value.instanceId}`, {
      method: 'PUT',
      body: payload
    })
    draftRevision.value = result.revision
    const normalized = (result.schemes || []).map(normalizeDraftItem)
    baselineSchemes.value = normalized.map(normalizeDraftItem)
    draftSchemes.value = normalized.map(normalizeDraftItem)
    confirmDialogOpen.value = false
    ElMessage.success(`已保存实例专属方案（修订版 r${result.revision}）`)
    await loadList()
  } catch (error) {
    ElMessage.error(error?.message || '实例专属方案保存失败')
  } finally {
    saving.value = false
  }
}

async function openEffective(inst) {
  effectiveData.value = null
  effectiveRole.value = ''
  effectiveSearch.value = ''
  effectiveOpen.value = true
  effectiveLoading.value = true
  try {
    effectiveData.value = await props.api(`/wechat-template-instances/${inst.instanceId}/effective`)
  } catch (error) {
    ElMessage.error(error?.message || '生效方案读取失败')
  } finally {
    effectiveLoading.value = false
  }
}

onMounted(loadList)
defineExpose({ loadList })
</script>

<style scoped>
.instance-overrides { display: grid; gap: 14px; }
.section-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
.filter-search { width: min(290px, 100%); }
.scheme-actions { display: flex; align-items: center; gap: 10px; }
.sub-line { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
.instance-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; border: 1px solid #fecdca; border-radius: 8px; background: #fef3f2; color: #b42318; font-size: 13px; }
.drawer-body { display: grid; gap: 14px; }
.instance-meta-card { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 14px 16px; border: 1px solid #eaecf0; border-radius: 10px; background: #f9fafb; }
.drawer-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.drawer-toolbar-left, .drawer-toolbar-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.drawer-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
.scheme-form { display: grid; gap: 2px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.form-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.library-keywords { border: 0; padding: 0; margin: 0 0 18px; min-width: 0; }
.library-keywords legend { display: flex; align-items: center; gap: 10px; padding: 0; margin-bottom: 8px; font-size: 13px; font-weight: 600; }
.inline-helpers { display: inline-flex; gap: 4px; }
.keyword-row { display: grid; grid-template-columns: minmax(0, 1fr) repeat(3, auto); align-items: center; gap: 4px; margin-bottom: 8px; }
.keyword-row .el-button { margin: 0; }
.field-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 6px 0 8px; font-size: 13px; font-weight: 700; }
.field-heading small { color: var(--el-text-color-secondary); font-size: 12px; font-weight: 400; }
.field-row.semantic { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)) auto; gap: 8px; margin-bottom: 8px; align-items: center; }
.field-row-ops { display: inline-flex; align-items: center; gap: 2px; }
.field-row-ops .el-button { margin: 0; }
.priority-item { margin-top: 12px; }
.preset-role-group { display: flex; gap: 16px; margin-top: 12px; }
.effective-filter { margin-bottom: 12px; }
.mobile-data-list { display: none; }
@media (max-width: 760px) {
  .desktop-only-table { display: none; }
  .mobile-data-list { display: block; }
  .form-grid, .form-grid.three { grid-template-columns: 1fr; }
  .field-row.semantic { grid-template-columns: 1fr; }
  .instance-meta-card { flex-direction: column; }
}
</style>
