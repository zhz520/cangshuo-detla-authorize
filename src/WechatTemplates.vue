<template>
  <section class="wechat-template-page">
    <ReadRegion :pending="busy" :loaded="readOnce" :error="readError" @retry="load"/>
    <el-alert
      title="默认方案无需配置。文案和字段是业务示例，实际内容、字段名和模板 ID 以各公众号的模板库为准。"
      type="info" :closable="false" show-icon class="page-alert" />

    <div class="section-head">
      <strong>业务模板方案</strong>
      <div class="scheme-actions">
        <el-select v-model="roleFilter" aria-label="筛选接收角色" placeholder="全部角色" clearable>
          <el-option v-for="(label,value) in roles" :key="value" :label="label" :value="value" />
        </el-select>
        <el-button type="primary" @click="open()">新增方案</el-button>
      </div>
    </div>

    <el-table v-if="readOnce" :data="visibleRows" row-key="id" :aria-busy="busy" stripe empty-text="没有符合条件的模板方案">
      <el-table-column prop="product_name" label="软件" min-width="130" />
      <el-table-column label="角色" width="100"><template #default="{ row }">{{ roleLabel(row.role) }}</template></el-table-column>
      <el-table-column label="场景" min-width="110"><template #default="{ row }">{{ scenarioLabel(row.scenario) }}</template></el-table-column>
      <el-table-column prop="name" label="方案名称" min-width="170" />
      <el-table-column label="字段" min-width="180">
        <template #default="{ row }">
          <span class="field-summary">{{ row.fieldSuggestions ? row.fieldSuggestions.map(field => field.label).join(' · ') : Object.keys(row.fields || {}).join(' · ') || '未配置' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="130">
        <template #default="{ row }">
          <el-tag v-if="row.source === 'DEFAULT'" type="info" size="small">系统默认</el-tag>
          <template v-else><span>v{{ row.version }}</span> <el-tag :type="row.status === 'ACTIVE' ? 'success' : 'info'" size="small">{{ statusLabels[row.status] || row.status }}</el-tag></template>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="205" fixed="right">
        <template #default="{ row }">
          <el-button v-if="row.source === 'DEFAULT'" link type="primary" @click="showPreview(row)">查看示例</el-button>
          <template v-else><el-button link type="primary" @click="open(row)">编辑</el-button><el-button v-if="row.product_id==='detla' && !row.mappingMode && Object.keys(row.fields).length" link @click="conversionRow=row">转换预览</el-button><el-button link :type="hasDefault(row) ? 'primary' : 'danger'" :loading="removingId === row.id" :disabled="!!removingId" @click="remove(row)">{{ hasDefault(row) ? '重置为系统默认' : '删除' }}</el-button></template>
          <el-button link type="primary" @click="copyScheme(row)">复制配置</el-button>
        </template>
      </el-table-column>
    </el-table>

    <WechatSchemeConversion :row="conversionRow" :api="api" @close="conversionRow=null" @saved="conversionRow=null;load()"/>
    <el-dialog v-model="previewOpen" :title="previewRow?.name || '默认方案'" width="min(620px,96vw)" append-to-body align-center destroy-on-close>
      <div v-if="previewRow" class="scheme-preview">
        <p class="preview-copy">{{ previewRow.example }}</p>
        <p class="muted">{{ previewRow.template_hint }}</p>
        <el-table :data="previewRow.fieldSuggestions" row-key="source" size="small">
          <el-table-column prop="label" label="字段建议" min-width="110" />
          <el-table-column prop="type" label="参考类型" min-width="130" />
          <el-table-column prop="example" label="示例值" min-width="160" />
        </el-table>
      </div>
      <template #footer>
        <el-button @click="previewOpen=false">关闭</el-button>
        <el-button type="primary" :disabled="!previewRow" @click="customizeDefault">自定义方案</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="dialog" :title="copyFrom ? '复制模板方案' : form.id ? '编辑模板方案' : '新增模板方案'" width="min(760px,96vw)" append-to-body align-center destroy-on-close>
      <el-form label-position="top" class="scheme-form">
        <div class="form-grid three">
          <el-form-item label="软件"><el-select v-model="form.productId" :disabled="scopeLocked || !!copyFrom"><el-option v-for="item in products" :key="item.id" :label="item.name" :value="item.id" /></el-select></el-form-item>
          <el-form-item label="接收角色"><el-select v-model="form.role" :disabled="scopeLocked" @change="copyFrom && (form.scenario = '')"><el-option v-for="(label,value) in roles" :key="value" :label="label" :value="value" /></el-select></el-form-item>
          <el-form-item label="业务场景"><el-select v-model="form.scenario" :disabled="scopeLocked"><el-option v-for="(label,value) in scenarios" :key="value" :label="label" :value="value" :disabled="!!copyFrom && !canCopyTo(value)" /></el-select></el-form-item>
        </div>
        <div class="form-grid">
          <el-form-item label="方案名称"><el-input v-model="form.name" maxlength="80" placeholder="例如：管理员 · 新订单" /></el-form-item>
          <el-form-item label="微信模板标题提示"><el-input v-model="form.templateHint" maxlength="160" placeholder="帮助客户在微信后台选择正确模板" /></el-form-item>
        </div>
        <el-form-item label="标准模板库短编号（选填）">
          <el-input v-model="form.templateIdShort" maxlength="128" placeholder="从微信标准模板库复制，不是公众号的发送模板 ID" />
        </el-form-item>
        <fieldset class="library-keywords">
          <legend>标准库关键词（按选用顺序）</legend>
          <div v-for="(_,index) in form.keywordNames" :key="index" class="keyword-row">
            <el-input v-model="form.keywordNames[index]" :aria-label="'关键词 ' + (index + 1)" maxlength="64">
              <template #prepend>{{ index + 1 }}</template>
            </el-input>
            <el-button text :disabled="index === 0" :aria-label="'上移关键词 ' + (index + 1)" @click="moveKeyword(index,-1)">上移</el-button>
            <el-button text :disabled="index === form.keywordNames.length - 1" :aria-label="'下移关键词 ' + (index + 1)" @click="moveKeyword(index,1)">下移</el-button>
            <el-button text type="danger" :aria-label="'移除关键词 ' + (index + 1)" @click="form.keywordNames.splice(index,1)">移除</el-button>
          </div>
          <el-button plain size="small" :disabled="form.keywordNames.length >= 20" @click="form.keywordNames.push('')">添加关键词</el-button>
        </fieldset>
        <el-form-item label="方案状态">
          <el-select v-model="form.status" :disabled="!!copyFrom">
            <el-option label="草稿" value="DRAFT" />
            <el-option label="发布" value="ACTIVE" />
            <el-option label="停用" value="DISABLED" />
          </el-select>
          <small class="status-help" v-if="form.status !== 'ACTIVE'">保存为草稿或停用后，不下发本方案，也不回退到系统默认。</small>
        </el-form-item>
        <div class="field-heading"><span>字段映射</span><small>{{ semantic ? '为每个已选关键词选择微信类型和业务数据。' : '保留原方案的固定变量名和业务数据。' }}</small></div>
        <div v-for="(field,index) in form.fields" :key="index" class="field-row" :class="{semantic}">
          <template v-if="semantic">
            <el-select v-model="field.label" :aria-label="'映射关键词 '+(index+1)" :placeholder="field.key ? field.key + '：选择对应关键词' : '选择已选关键词'">
              <el-option v-for="name in form.keywordNames.filter(n=>n.trim())" :key="name" :label="name.trim()" :value="name.trim()"/>
            </el-select>
            <el-select v-model="field.type" :aria-label="'微信类型 '+(index+1)" placeholder="微信类型"><el-option v-for="type in types" :key="type" :value="type"/></el-select>
          </template>
          <el-input v-else v-model="field.key" :aria-label="`微信字段名 ${index + 1}`" maxlength="64" placeholder="实际微信模板变量名" />
          <el-select v-if="form.productId === 'detla'" v-model="field.source" filterable
            :aria-label="`系统数据源 ${index + 1}`" placeholder="选择或搜索系统数据源" no-match-text="没有匹配的数据源">
            <el-option-group v-for="group in sourceGroups" :key="group.name" :label="group.name">
              <el-option v-for="item in group.items" :key="item.source" :value="item.source" :label="item.label + ' · ' + item.source" />
            </el-option-group>
          </el-select>
          <el-input v-else v-model="field.source" :aria-label="`系统数据源 ${index + 1}`" maxlength="64" placeholder="填写该软件支持的数据源" />
          <el-button text type="danger" @click="form.fields.splice(index,1)">删除</el-button>
        </div>
        <el-button plain size="small" @click="form.fields.push({key:'',label:'',type:'',source:''})">添加字段</el-button>
        <el-form-item label="优先展示字段（选填）">
          <el-select v-model="form.priorityDisplaySource" aria-label="优先展示字段" aria-describedby="priority-display-note" :empty-values="[null, undefined]">
            <el-option label="不指定" value="" />
            <el-option v-for="source in priorityOptions" :key="source" :value="source"
              :label="form.productId === 'detla' && sourceLabels.has(source) ? sourceLabels.get(source) + ' · ' + source : source" />
          </el-select>
          <small id="priority-display-note">仅为本地展示偏好，不代表微信端已生效。</small>
        </el-form-item>
        <el-form-item label="消息点击链接（选填）"><el-input v-model="form.url" maxlength="2000" placeholder="客户域名下的页面地址，由客户实例可再覆盖" /></el-form-item>
        <div class="form-grid">
          <el-form-item label="小程序 AppID（选填）"><el-input v-model="form.miniAppId" maxlength="64" /></el-form-item>
          <el-form-item label="小程序页面路径（选填）"><el-input v-model="form.miniPagepath" maxlength="200" /></el-form-item>
        </div>
      </el-form>
      <template #footer><el-button @click="dialog=false">取消</el-button><el-button type="primary" :loading="saving" @click="save">{{ copyFrom ? '保存副本草稿' : '保存方案' }}</el-button></template>
    </el-dialog>
  </section>
</template>

<script setup>
import WechatSchemeConversion from './WechatSchemeConversion.vue'
import {semanticPlan,types,uniqueMappedSources} from '../server/wechat-semantic-plan.mjs'
import sourceCatalog from '../server/wechat-notification-sources.json'
import { defaultWechatTemplateRows } from '../server/wechat-template-defaults.mjs'
import ReadRegion from './ReadRegion.vue'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'

const props = defineProps({ api: { type: Function, required: true }, products: { type: Array, default: () => [] } })
const roles = { USER: '客户', PLAYER: '打手', ADMIN: '管理员', CS: '客服' }
const scenarios = { new_order: '新订单', order_status: '订单状态', refund_status: '退款/提现', complaint_status: '投诉状态', staff_review: '员工审核' }
const statusLabels = { ACTIVE: '已发布', DRAFT: '草稿', DISABLED: '已停用' }
const rows = ref([]), busy = ref(false), saving = ref(false), dialog = ref(false)
const roleFilter = ref(''), previewOpen = ref(false), previewRow = ref(null), fieldSuggestions = ref([])
const form = reactive({ priorityDisplaySource:'', templateIdShort:'', keywordNames:[], id: '', productId: 'detla', role: 'ADMIN', scenario: 'new_order', name: '', templateHint: '', fields: [], url: '', miniAppId: '', miniPagepath: '', status: 'DRAFT' })
const visibleRows = computed(() => roleFilter.value ? rows.value.filter(row => row.role === roleFilter.value) : rows.value)
const conversionRow=ref(null), copyFrom=ref(null)
const removingId = ref('')
const defaultScopes = new Set(defaultWechatTemplateRows({ id: 'detla' }).map(r => JSON.stringify([r.product_id, r.role, r.scenario])))
const hasDefault = row => defaultScopes.has(JSON.stringify([row.product_id, row.role, row.scenario]))
const semantic=computed(()=>form.productId==='detla' && (!form.id || form.mappingMode==='SEMANTIC'))
const priorityOptions = computed(() => uniqueMappedSources(form.fields.map(field => field.source.trim())))
const sourceLabels = new Map(sourceCatalog.map(item => [item.source, item.label]))
watch(priorityOptions, options => {
  if (!options.includes(form.priorityDisplaySource)) form.priorityDisplaySource = ''
})
const scopeLocked = computed(() => Boolean(form.id || fieldSuggestions.value.length))
const sourceGroups = computed(() => {
  const suggestion = defaultWechatTemplateRows({ id: form.productId }).find(row => row.role === form.role && row.scenario === form.scenario)
  const preferred = new Set(suggestion?.fieldSuggestions.map(f => f.source))
  const groups = new Map()
  for (const item of sourceCatalog) {
    const name = preferred.has(item.source) ? '当前场景常用' : item.group
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name).push(item)
  }
  return [...groups].sort(([a], [b]) => Number(b === '当前场景常用') - Number(a === '当前场景常用')).map(([name, items]) => ({ name, items }))
})
function roleLabel(value) { return roles[value] || value }
function scenarioLabel(value) { return scenarios[value] || value }

const readOnce = ref(false)
const readError = ref('')
async function load() {
  busy.value = true
  readError.value = ''
  try { rows.value = await props.api('/wechat-template-schemes'); readOnce.value=true } catch (error) { readError.value = error?.message || '模板方案加载失败' } finally { busy.value = false }
}
function open(row = null) {
  copyFrom.value = null
  const isDefault = row?.source === 'DEFAULT'
  fieldSuggestions.value = isDefault ? row.fieldSuggestions : []
  Object.assign(form, { priorityDisplaySource:row?.priorityDisplaySource ?? '', mappingMode:row?.mappingMode,expectedVersion:row?.version,templateIdShort:'', keywordNames:[], id: '', productId: row?.product_id || props.products[0]?.id || 'detla', role: roleFilter.value || 'ADMIN', scenario: 'new_order', name: '', templateHint: '', fields: [], url: '', miniAppId: '', miniPagepath: '', status: 'DRAFT' }, row ? {
    id: isDefault ? '' : row.id, productId: row.product_id, role: row.role, scenario: row.scenario, name: row.name, templateHint: row.template_hint || '',
    templateIdShort:row.templateIdShort, keywordNames:[...row.keywordNames],
    fields: row.mappingMode === 'SEMANTIC' ? row.fieldSuggestions.map(x=>({...x})) : Object.entries(row.fields || {}).map(([key, source]) => ({ key, source })), url: row.url || '',
    miniAppId: row.miniprogram?.appid || '', miniPagepath: row.miniprogram?.pagepath || '', status: isDefault ? 'DRAFT' : row.status
  } : {})
  if (!form.fields.length && form.status !== 'DISABLED') form.fields = [{ key: '', label:'', type:'', source: '' }]
  dialog.value = true
}
function canCopyTo(scenario) {
  if (!scenario || !copyFrom.value) return false
  if (copyFrom.value.role === form.role && copyFrom.value.scenario === scenario) return false
  return !rows.value.some(r => r.product_id === form.productId && r.role === form.role && r.scenario === scenario && r.source !== 'DEFAULT')
}
function copyScheme(row) {
  open(row)
  copyFrom.value = { role: row.role, scenario: row.scenario }
  fieldSuggestions.value = []
  Object.assign(form, { id: '', expectedVersion: undefined, status: 'DRAFT', scenario: '', name: row.name.slice(0,75) + '（副本）' })
  if (row.source === 'DEFAULT') {
    form.keywordNames = row.fieldSuggestions.map(f => f.label)
    form.fields = row.fieldSuggestions.map(({label,type,source}) => ({label,type,source}))
  } else if (row.product_id === 'detla' && row.mappingMode !== 'SEMANTIC') {
    // A fixed key encodes its type, not its business meaning. Never infer a label from its index.
    form.fields = form.fields.map(f => {
      const type = (f.key || '').replace(/\d+$/, '')
      return { ...f, label: '', type: types.includes(type) ? type : '' }
    })
  }
}
function moveKeyword(index, offset) {
  const [name] = form.keywordNames.splice(index, 1)
  form.keywordNames.splice(index + offset, 0, name)
}
function showPreview(row) {
  previewRow.value = row
  previewOpen.value = true
}
function customizeDefault() {
  previewOpen.value = false
  open(previewRow.value)
}
async function save() {
  if (saving.value) return
  if (copyFrom.value && !canCopyTo(form.scenario)) return ElMessage.warning('请选择未配置自定义方案的其他角色或场景')
  if (!form.name.trim()) return ElMessage.warning('请填写方案名称')
  const entries = semantic.value ? [] : form.fields.map(item => [item.key.trim(), item.source.trim()]).filter(([key, source]) => key || source)
  if (entries.some(([key, source]) => !key || !source)) return ElMessage.warning('请补全字段名和数据源，或删除未填完的映射')
  if (new Set(entries.map(([key]) => key)).size !== entries.length) return ElMessage.warning('微信字段名不能重复')
  if (!semantic.value && !entries.length && form.status !== 'DISABLED') return ElMessage.warning('至少配置一个字段映射')
  if (Boolean(form.miniAppId.trim()) !== Boolean(form.miniPagepath.trim())) return ElMessage.warning('小程序 AppID 和页面路径需要同时填写')
  const templateIdShort = form.templateIdShort.trim()
  const keywordNames = form.keywordNames.map(name => name.trim())
  if (keywordNames.length && !templateIdShort && !semantic.value) return ElMessage.warning('配置标准库关键词时须填写短编号')
  if (keywordNames.includes('') || new Set(keywordNames).size !== keywordNames.length) return ElMessage.warning('请填写不重复的关键词，或移除空行')
  const fields = Object.fromEntries(entries)
  saving.value = true
  try {
    const body = { priorityDisplaySource: form.priorityDisplaySource, productId: form.productId, role: form.role, scenario: form.scenario, name: form.name, templateHint: form.templateHint, templateIdShort, keywordNames, fields, url: form.url, miniprogram: form.miniAppId ? { appid: form.miniAppId, pagepath: form.miniPagepath } : {}, status: form.status }
    if(form.id) body.expectedVersion=form.expectedVersion
    if(semantic.value){
      body.mappingMode='SEMANTIC'
      body.fieldSuggestions=semanticPlan(keywordNames,form.fields.map(({label,type,source})=>({label,type,source})),sourceCatalog)
    }
    if (form.id) await props.api(`/wechat-template-schemes/${form.id}`, { method: 'PUT', body })
    else await props.api('/wechat-template-schemes', { method: 'POST', body })
    dialog.value = false
    ElMessage.success('模板方案已保存')
    await load()
  } catch (error) { ElMessage.error(error?.message || '模板方案保存失败') } finally { saving.value = false }
}
async function remove(row) {
  if (removingId.value || row.source === 'DEFAULT') return
  const reset = hasDefault(row)
  const title = reset ? '重置为系统默认' : '删除模板方案'
  const subject = [row.product_name, roleLabel(row.role), scenarioLabel(row.scenario)].join(' / ')
  const message = reset
    ? `确定将「${subject}」恢复为系统默认方案？此操作会移除当前自定义配置，不会改动客户已手工保存的公众号映射。`
    : `确定删除「${row.name}」？该场景没有系统默认方案。`
  try { await ElMessageBox.confirm(message, title, { type: 'warning', confirmButtonText: reset ? '确认重置' : '确认删除', cancelButtonText: '取消' }) } catch { return }
  if (removingId.value) return
  removingId.value = row.id
  try {
    await props.api(`/wechat-template-schemes/${row.id}`, { method: 'DELETE' })
    await load()
    ElMessage.success(reset ? '已恢复系统默认方案' : '模板方案已删除')
  } catch (error) { ElMessage.error(error?.message || (reset ? '重置失败' : '删除失败')) }
  finally { removingId.value = '' }
}
onMounted(load)
</script>

<style scoped>
.wechat-template-page { display:grid; grid-template-columns:minmax(0,1fr); gap:16px; }
.page-alert { margin-bottom:0; }
.section-head { display:flex; align-items:center; justify-content:space-between; gap:16px; }
.section-head strong { font-size:15px; }
.scheme-actions { display:flex; align-items:center; gap:12px; }.scheme-actions .el-select { width:128px; }
.muted,.status-help { color:var(--el-text-color-secondary); font-size:12px; }.status-help { flex-basis:100%; }
.field-summary { color:var(--el-text-color-secondary); font-size:12px; }
.preview-copy { margin:0; padding:14px 16px; background:var(--el-fill-color-light); border-radius:8px; color:var(--el-text-color-primary); line-height:1.65; }
.scheme-form { display:grid; gap:2px; }.form-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }.form-grid.three { grid-template-columns:repeat(3,minmax(0,1fr)); }
.library-keywords { border:0; padding:0; margin:0 0 18px; min-width:0; }
.library-keywords legend { padding:0; margin-bottom:8px; font-size:14px; }
.keyword-row { display:grid; grid-template-columns:minmax(0,1fr) repeat(3,auto); align-items:center; gap:4px; margin-bottom:8px; }
.keyword-row .el-button { margin:0; }
.field-heading { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 12px; margin:6px 0 8px; font-size:13px; font-weight:700; }.field-heading small { color:var(--el-text-color-secondary); font-size:12px; font-weight:400; }
.field-row { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)) auto; gap:8px; margin-bottom:8px; }
.field-row.semantic{grid-template-columns:repeat(3,minmax(0,1fr)) auto}
@media(max-width:560px){.section-head{align-items:flex-start;flex-direction:column}.form-grid,.form-grid.three{grid-template-columns:1fr}.field-row,.field-row.semantic{grid-template-columns:minmax(0,1fr) auto}.field-row>:first-child{grid-column:1/-1}}
</style>
