<template>
  <section class="wechat-template-page">
    <ReadRegion :pending="busy" :loaded="readOnce" :error="readError" @retry="loadAll" />

    <div v-if="readOnce" class="insight-grid wechat-insight-grid">
      <article class="insight-card">
        <span>模板方案总数</span>
        <strong>{{ stats.total }}</strong>
        <small>含 {{ stats.defaults }} 条系统默认</small>
      </article>
      <article class="insight-card">
        <span>已发布自定义</span>
        <strong>{{ stats.activeCustom }}</strong>
        <small>对客户端实时生效</small>
      </article>
      <article class="insight-card">
        <span>草稿 / 已停用</span>
        <strong>{{ stats.inactiveCustom }}</strong>
        <small>暂不下发到客户实例</small>
      </article>
      <article class="insight-card clickable" tabindex="0" role="button" @click="activeTab = 'instances'" @keydown.enter="activeTab = 'instances'">
        <span>实例专属覆盖</span>
        <strong>{{ instanceStats.configuredInstances }}</strong>
        <small>共 {{ instanceStats.totalSchemes }} 条专属方案（点击管理）</small>
      </article>
    </div>

    <el-tabs v-model="activeTab" v-tab-motion="activeTab" class="template-tabs motion-tabs" v-if="readOnce">
      <el-tab-pane label="业务模板方案" name="schemes">
        <div class="section-head">
          <div class="filter-bar">
            <el-input
              v-model="keywordFilter"
              clearable
              aria-label="搜索模板方案"
              placeholder="搜索名称、短编号、关键词或数据源"
              class="filter-search"
            />
            <el-select v-model="productFilter" aria-label="筛选软件" placeholder="全部软件" clearable class="filter-select">
              <el-option v-for="item in products" :key="item.id" :label="item.name" :value="item.id" />
            </el-select>
            <el-select v-model="roleFilter" aria-label="筛选接收角色" placeholder="全部角色" clearable class="filter-select">
              <el-option v-for="(label, value) in ROLE_LABELS" :key="value" :label="label" :value="value" />
            </el-select>
            <el-select v-model="scenarioFilter" aria-label="筛选业务场景" placeholder="全部场景" clearable class="filter-select">
              <el-option v-for="(label, value) in SCENARIO_LABELS" :key="value" :label="label" :value="value" />
            </el-select>
            <el-select v-model="statusFilter" aria-label="筛选方案状态" placeholder="全部状态" clearable class="filter-select">
              <el-option label="已发布" value="ACTIVE" />
              <el-option label="草稿" value="DRAFT" />
              <el-option label="已停用" value="DISABLED" />
              <el-option label="系统默认" value="DEFAULT" />
            </el-select>
            <el-button v-if="hasActiveFilters" text @click="resetFilters">重置筛选</el-button>
            <span v-if="readOnce" class="muted count-badge">显示 {{ visibleRows.length }} / {{ rows.length }}</span>
          </div>
          <div class="scheme-actions">
            <el-button @click="openImportDialog">导入 JSON</el-button>
            <el-button @click="exportVisibleSchemes">导出 JSON</el-button>
            <el-button type="primary" @click="open()">新增方案</el-button>
          </div>
        </div>

        <div v-if="selectedRows.length" class="batch-bar" role="region" aria-label="批量操作">
          <span class="batch-summary">已选 <strong>{{ selectedRows.length }}</strong> 项自定义方案</span>
          <div class="batch-actions">
            <el-button size="small" :loading="batchBusy" @click="runBatch('PUBLISH')">批量发布</el-button>
            <el-button size="small" :loading="batchBusy" @click="runBatch('DRAFT')">批量转草稿</el-button>
            <el-button size="small" :loading="batchBusy" @click="runBatch('DISABLE')">批量停用</el-button>
            <el-button size="small" @click="exportSelectedSchemes">导出选中</el-button>
            <el-button size="small" type="danger" plain :loading="batchBusy" @click="runBatch('DELETE')">批量重置 / 删除</el-button>
            <el-button size="small" text @click="clearSelection">取消选择</el-button>
          </div>
        </div>

        <div v-if="readOnce" class="mobile-data-list">
          <article v-for="row in visibleRows" :key="row.id" class="mobile-data-card">
            <header>
              <div>
                <strong>{{ row.name }}</strong>
                <small>{{ row.product_name }} · {{ roleLabel(row.role) }} · {{ scenarioLabel(row.scenario) }}</small>
              </div>
              <el-tag v-if="row.source === 'DEFAULT'" type="info" size="small">系统默认</el-tag>
              <el-tag v-else :type="STATUS_TAG_TYPES[row.status] || 'info'" size="small">v{{ row.version }} {{ STATUS_LABELS[row.status] || row.status }}</el-tag>
            </header>
            <dl>
              <div><dt>字段</dt><dd>{{ formatSchemeFieldsSummary(row) }}</dd></div>
              <div v-if="row.templateIdShort"><dt>短编号</dt><dd>{{ row.templateIdShort }}</dd></div>
              <div v-if="row.source !== 'DEFAULT'"><dt>更新时间</dt><dd>{{ formatTime(row.updated_at) }}</dd></div>
            </dl>
            <footer>
              <template v-if="row.source === 'DEFAULT'">
                <el-button size="small" @click="showPreview(row)">查看示例</el-button>
                <el-button size="small" type="primary" @click="copyScheme(row)">复制配置</el-button>
              </template>
              <template v-else>
                <el-button size="small" @click="openDetail(row)">详情</el-button>
                <el-button size="small" @click="open(row)">编辑</el-button>
                <el-button size="small" @click="toggleStatus(row)">{{ row.status === 'ACTIVE' ? '停用' : '发布' }}</el-button>
                <el-button size="small" @click="copyScheme(row)">复制配置</el-button>
                <el-button size="small" :type="hasDefault(row) ? 'primary' : 'danger'" plain @click="remove(row)">{{ hasDefault(row) ? '重置为系统默认' : '删除' }}</el-button>
              </template>
            </footer>
          </article>
          <el-empty v-if="!visibleRows.length" description="没有符合条件的模板方案" />
        </div>

        <el-table
          v-if="readOnce"
          ref="tableRef"
          :data="visibleRows"
          row-key="id"
          :aria-busy="busy"
          stripe
          class="desktop-only-table"
          empty-text="没有符合条件的模板方案"
          @selection-change="onSelectionChange"
        >
          <el-table-column type="selection" width="44" :selectable="row => row.source !== 'DEFAULT'" />
          <el-table-column prop="product_name" label="软件" min-width="115" />
          <el-table-column label="角色" width="84"><template #default="{ row }">{{ roleLabel(row.role) }}</template></el-table-column>
          <el-table-column label="场景" min-width="105"><template #default="{ row }">{{ scenarioLabel(row.scenario) }}</template></el-table-column>
          <el-table-column label="方案名称" min-width="180">
            <template #default="{ row }">
              <div class="name-cell">
                <span>{{ row.name }}</span>
                <div class="name-badges">
                  <code v-if="row.templateIdShort" class="mini-code">#{{ row.templateIdShort }}</code>
                  <el-tag v-if="row.source !== 'DEFAULT' && !row.mappingMode && row.product_id === 'detla'" size="small" type="warning">固定映射</el-tag>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="字段" min-width="190">
            <template #default="{ row }">
              <span class="field-summary">{{ formatSchemeFieldsSummary(row) }}</span>
              <div v-if="row.priorityDisplaySource" class="priority-note">优先：{{ SOURCE_LABELS.get(row.priorityDisplaySource) || row.priorityDisplaySource }}</div>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="128">
            <template #default="{ row }">
              <el-tag v-if="row.source === 'DEFAULT'" type="info" size="small">系统默认</el-tag>
              <template v-else>
                <span class="version-tag">v{{ row.version }}</span>
                <el-tag :type="STATUS_TAG_TYPES[row.status] || 'info'" size="small">{{ STATUS_LABELS[row.status] || row.status }}</el-tag>
              </template>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="270" fixed="right">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button v-if="row.source === 'DEFAULT'" link type="primary" @click="showPreview(row)">查看示例</el-button>
                <template v-else>
                  <el-button link type="primary" @click="openDetail(row)">详情</el-button>
                  <el-button link type="primary" @click="open(row)">编辑</el-button>
                  <el-button link :type="row.status === 'ACTIVE' ? 'warning' : 'success'" :loading="statusBusyId === row.id" @click="toggleStatus(row)">
                    {{ row.status === 'ACTIVE' ? '停用' : '发布' }}
                  </el-button>
                  <el-button v-if="row.product_id === 'detla' && !row.mappingMode && Object.keys(row.fields).length" link @click="conversionRow = row">转换预览</el-button>
                  <el-button link :type="hasDefault(row) ? 'primary' : 'danger'" :loading="removingId === row.id" :disabled="!!removingId" @click="remove(row)">
                    {{ hasDefault(row) ? '重置为系统默认' : '删除' }}
                  </el-button>
                  <el-button link @click="exportSingleScheme(row)">导出</el-button>
                </template>
                <el-button link type="primary" @click="copyScheme(row)">复制配置</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="实例专属方案" name="instances">
        <WechatInstanceOverrides ref="overridesRef" :api="api" @updated="onInstancesUpdated" />
      </el-tab-pane>
    </el-tabs>

    <WechatSchemeConversion :row="conversionRow" :api="api" @close="conversionRow = null" @saved="conversionRow = null; load()" />

    <el-dialog v-model="previewOpen" :title="previewRow?.name || '默认方案'" width="min(620px, 96vw)" append-to-body align-center destroy-on-close>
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
        <el-button @click="previewOpen = false">关闭</el-button>
        <el-button type="primary" :disabled="!previewRow" @click="customizeDefault">自定义方案</el-button>
      </template>
    </el-dialog>

    <el-drawer v-model="detailOpen" :title="detailRow ? `方案详情 · ${detailRow.name}` : '方案详情'" size="min(640px, 96vw)" append-to-body destroy-on-close>
      <div v-if="detailRow" class="detail-body">
        <div class="detail-head">
          <div class="detail-badges">
            <el-tag :type="STATUS_TAG_TYPES[detailRow.status] || 'info'" size="small">{{ STATUS_LABELS[detailRow.status] || detailRow.status }}</el-tag>
            <el-tag type="info" size="small">版本 v{{ detailRow.version }}</el-tag>
            <el-tag type="info" size="small">{{ detailRow.mappingMode === 'SEMANTIC' ? '语义映射' : '固定变量映射' }}</el-tag>
            <code v-if="detailRow.templateIdShort" class="mini-code">短编号 {{ detailRow.templateIdShort }}</code>
          </div>
          <span class="muted">更新于 {{ formatTime(detailRow.updated_at) }}</span>
        </div>

        <dl class="detail-meta-grid">
          <div><dt>所属软件</dt><dd>{{ detailRow.product_name }}</dd></div>
          <div><dt>接收角色</dt><dd>{{ roleLabel(detailRow.role) }}</dd></div>
          <div><dt>业务场景</dt><dd>{{ scenarioLabel(detailRow.scenario) }}</dd></div>
          <div><dt>优先展示字段</dt><dd>{{ detailRow.priorityDisplaySource ? `${SOURCE_LABELS.get(detailRow.priorityDisplaySource) || detailRow.priorityDisplaySource} (${detailRow.priorityDisplaySource})` : '不指定' }}</dd></div>
          <div><dt>标题提示</dt><dd>{{ detailRow.template_hint || '—' }}</dd></div>
          <div><dt>跳转链接</dt><dd>{{ detailRow.url || '—' }}</dd></div>
          <div v-if="detailRow.miniprogram?.appid"><dt>关联小程序</dt><dd>{{ detailRow.miniprogram.appid }} → {{ detailRow.miniprogram.pagepath }}</dd></div>
        </dl>

        <section class="wechat-mock-card" aria-label="微信消息卡片预览">
          <header>
            <strong>{{ detailRow.template_hint || detailRow.name }}</strong>
            <small>模拟发送效果（按当前字段映射渲染）</small>
          </header>
          <ul v-if="detailPreviewRows.length">
            <li v-for="item in detailPreviewRows" :key="item.index" :class="{ priority: item.isPriority }">
              <span class="mock-label">{{ item.keyOrLabel }}：</span>
              <span class="mock-value">{{ item.exampleValue }}</span>
              <el-tag v-if="item.isPriority" size="small" type="warning">优先展示</el-tag>
            </li>
          </ul>
          <p v-else class="muted">暂无字段映射。</p>
        </section>

        <div>
          <div class="field-heading"><span>字段映射明细</span><small>共 {{ detailPreviewRows.length }} 项</small></div>
          <el-table :data="detailPreviewRows" row-key="index" size="small" stripe>
            <el-table-column prop="index" label="#" width="48" />
            <el-table-column prop="keyOrLabel" label="关键词 / 变量名" min-width="120" />
            <el-table-column prop="type" label="微信类型" width="120" />
            <el-table-column label="业务数据源" min-width="180">
              <template #default="{ row }">{{ row.sourceLabel }} · <code>{{ row.source }}</code></template>
            </el-table-column>
          </el-table>
        </div>
      </div>
      <template #footer>
        <div v-if="detailRow" class="detail-footer">
          <el-button @click="exportSingleScheme(detailRow)">导出 JSON</el-button>
          <el-button @click="detailOpen = false; copyScheme(detailRow)">复制配置</el-button>
          <el-button v-if="detailRow.status !== 'DRAFT'" @click="changeDetailStatus(detailRow, 'DRAFT')">转为草稿</el-button>
          <el-button :type="detailRow.status === 'ACTIVE' ? 'warning' : 'success'" @click="toggleStatus(detailRow, true)">
            {{ detailRow.status === 'ACTIVE' ? '停用方案' : '发布方案' }}
          </el-button>
          <el-button type="primary" @click="detailOpen = false; open(detailRow)">编辑方案</el-button>
        </div>
      </template>
    </el-drawer>

    <el-dialog v-model="importDialogOpen" title="导入公众号模板方案 JSON" width="min(680px, 96vw)" append-to-body align-center destroy-on-close>
      <div class="import-body">
        <div class="import-controls">
          <label class="file-upload-label">
            <input type="file" accept=".json,application/json" @change="onImportFilePicked" />
            <span>选择本地 JSON 文件</span>
          </label>
          <div class="mode-switch" role="radiogroup" aria-label="导入策略">
            <button
              type="button"
              role="radio"
              :aria-checked="importMode === 'CREATE_ONLY'"
              :class="{ active: importMode === 'CREATE_ONLY' }"
              @click="importMode = 'CREATE_ONLY'"
            >仅新增（遇同场景报错）</button>
            <button
              type="button"
              role="radio"
              :aria-checked="importMode === 'UPSERT'"
              :class="{ active: importMode === 'UPSERT' }"
              @click="importMode = 'UPSERT'"
            >覆盖更新同场景</button>
          </div>
        </div>
        <el-input
          v-model="importRaw"
          type="textarea"
          :rows="8"
          maxlength="60000"
          aria-label="导入方案 JSON"
          placeholder="粘贴导出的 JSON 包（或单条 / 数组格式方案），单次最多 30 条"
        />
        <el-alert
          v-if="importRaw.trim()"
          :type="parsedImport.ok ? 'success' : 'error'"
          :title="parsedImport.ok ? `已识别 ${parsedImport.schemes.length} 条方案，准备按「${importMode === 'UPSERT' ? '覆盖更新' : '仅新增'}」导入` : parsedImport.error"
          :closable="false"
          show-icon
        />
      </div>
      <template #footer>
        <el-button @click="importDialogOpen = false">取消</el-button>
        <el-button type="primary" :disabled="!parsedImport.ok" :loading="importing" @click="submitImport">确认导入</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="dialog" :title="copyFrom ? '复制模板方案' : form.id ? '编辑模板方案' : '新增模板方案'" width="min(780px, 96vw)" append-to-body align-center destroy-on-close>
      <el-form label-position="top" class="scheme-form">
        <div class="form-grid three">
          <el-form-item label="软件">
            <el-select v-model="form.productId" :disabled="scopeLocked || !!copyFrom">
              <el-option v-for="item in products" :key="item.id" :label="item.name" :value="item.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="接收角色">
            <el-select v-model="form.role" :disabled="scopeLocked" @change="copyFrom && (form.scenario = '')">
              <el-option v-for="(label, value) in ROLE_LABELS" :key="value" :label="label" :value="value" :disabled="!!form.scenario && !wechatRoleApplies(form.productId, value, form.scenario)" />
            </el-select>
          </el-form-item>
          <el-form-item label="业务场景">
            <el-select v-model="form.scenario" :disabled="scopeLocked" @change="!wechatRoleApplies(form.productId, form.role, form.scenario) && (form.role = 'ADMIN')">
              <el-option v-for="(label, value) in SCENARIO_LABELS" :key="value" :label="label" :value="value" :disabled="(!!copyFrom && !canCopyTo(value)) || !wechatRoleApplies(form.productId, form.role, value)" />
            </el-select>
          </el-form-item>
        </div>
        <div class="form-grid">
          <el-form-item label="方案名称"><el-input v-model="form.name" maxlength="80" placeholder="例如：管理员 · 新订单" /></el-form-item>
          <el-form-item label="微信模板标题提示"><el-input v-model="form.templateHint" maxlength="160" placeholder="帮助客户在微信后台选择正确模板" /></el-form-item>
        </div>
        <el-form-item label="标准模板库短编号（选填）">
          <el-input v-model="form.templateIdShort" maxlength="128" placeholder="从微信标准模板库复制，不是公众号的发送模板 ID" />
        </el-form-item>
        <fieldset class="library-keywords">
          <legend>
            标准库关键词（按选用顺序）
            <span v-if="semantic" class="legend-actions">
              <el-button text size="small" @click="fillRecommendedFields">填充推荐字段</el-button>
              <el-button text size="small" type="danger" @click="clearFieldsAndKeywords">清空映射</el-button>
            </span>
          </legend>
          <div v-for="(_, index) in form.keywordNames" :key="index" class="keyword-row">
            <el-input v-model="form.keywordNames[index]" :aria-label="'关键词 ' + (index + 1)" maxlength="64">
              <template #prepend>{{ index + 1 }}</template>
            </el-input>
            <el-button text :disabled="index === 0" :aria-label="'上移关键词 ' + (index + 1)" @click="moveKeyword(index, -1)">上移</el-button>
            <el-button text :disabled="index === form.keywordNames.length - 1" :aria-label="'下移关键词 ' + (index + 1)" @click="moveKeyword(index, 1)">下移</el-button>
            <el-button text type="danger" :aria-label="'移除关键词 ' + (index + 1)" @click="form.keywordNames.splice(index, 1)">移除</el-button>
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
        <div class="field-heading">
          <span>字段映射</span>
          <small>{{ semantic ? '为每个已选关键词选择微信类型和业务数据。' : '保留原方案的固定变量名和业务数据。' }}</small>
        </div>
        <div v-for="(field, index) in form.fields" :key="index" class="field-row" :class="{ semantic }">
          <template v-if="semantic">
            <el-select v-model="field.label" :aria-label="'映射关键词 ' + (index + 1)" :placeholder="field.key ? field.key + '：选择对应关键词' : '选择已选关键词'">
              <el-option v-for="name in form.keywordNames.filter(n => n.trim())" :key="name" :label="name.trim()" :value="name.trim()" />
            </el-select>
            <el-select v-model="field.type" :aria-label="'微信类型 ' + (index + 1)" placeholder="微信类型">
              <el-option v-for="type in types" :key="type" :value="type" />
            </el-select>
          </template>
          <el-input v-else v-model="field.key" :aria-label="`微信字段名 ${index + 1}`" maxlength="64" placeholder="实际微信模板变量名" />
          <el-select
            v-if="form.productId === 'detla'"
            v-model="field.source"
            filterable
            :aria-label="`系统数据源 ${index + 1}`"
            placeholder="选择或搜索系统数据源"
            no-match-text="没有匹配的数据源"
          >
            <el-option-group v-for="group in sourceGroups" :key="group.name" :label="group.name">
              <el-option v-for="item in group.items" :key="item.source" :value="item.source" :label="item.label + ' · ' + item.source" />
            </el-option-group>
          </el-select>
          <el-input v-else v-model="field.source" :aria-label="`系统数据源 ${index + 1}`" maxlength="64" placeholder="填写该软件支持的数据源" />
          <div class="field-ops">
            <el-button text :disabled="index === 0" :aria-label="'上移字段 ' + (index + 1)" @click="moveField(index, -1)">上移</el-button>
            <el-button text :disabled="index === form.fields.length - 1" :aria-label="'下移字段 ' + (index + 1)" @click="moveField(index, 1)">下移</el-button>
            <el-button text type="danger" @click="form.fields.splice(index, 1)">删除</el-button>
          </div>
        </div>
        <el-button plain size="small" :disabled="form.fields.length >= 20" @click="form.fields.push({ key: '', label: '', type: '', source: '' })">添加字段</el-button>
        <el-form-item label="优先展示字段（选填）" class="priority-item">
          <el-select v-model="form.priorityDisplaySource" aria-label="优先展示字段" aria-describedby="priority-display-note" :empty-values="[null, undefined]">
            <el-option label="不指定" value="" />
            <el-option
              v-for="source in priorityOptions"
              :key="source"
              :value="source"
              :label="form.productId === 'detla' && sourceLabels.has(source) ? sourceLabels.get(source) + ' · ' + source : source"
            />
          </el-select>
          <small id="priority-display-note">仅为本地展示偏好，不代表微信端已生效。</small>
        </el-form-item>
        <el-form-item label="消息点击链接（选填）"><el-input v-model="form.url" maxlength="2000" placeholder="客户域名下的页面地址，由客户实例可再覆盖" /></el-form-item>
        <div class="form-grid">
          <el-form-item label="小程序 AppID（选填）"><el-input v-model="form.miniAppId" maxlength="64" /></el-form-item>
          <el-form-item label="小程序页面路径（选填）"><el-input v-model="form.miniPagepath" maxlength="200" /></el-form-item>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">{{ copyFrom ? '保存副本草稿' : '保存方案' }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup>
import WechatSchemeConversion from './WechatSchemeConversion.vue'
import WechatInstanceOverrides from './WechatInstanceOverrides.vue'
import { semanticPlan, types, uniqueMappedSources } from '../server/wechat-semantic-plan.mjs'
import sourceCatalog from '../server/wechat-notification-sources.json'
import { defaultWechatTemplateRows, wechatRoleApplies } from '../server/wechat-template-defaults.mjs'
import ReadRegion from './ReadRegion.vue'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ROLE_LABELS,
  SCENARIO_LABELS,
  STATUS_LABELS,
  STATUS_TAG_TYPES,
  SOURCE_LABELS,
  hasDefaultScope,
  formatTime,
  formatSchemeFieldsSummary,
  buildMessagePreviewRows,
  buildGroupedSources,
  buildApprovalPresetScheme,
  serializeSchemesForExport,
  parseImportPayload,
  downloadJsonFile
} from './wechat-template-helpers.js'

const props = defineProps({ api: { type: Function, required: true }, products: { type: Array, default: () => [] } })

const activeTab = ref('schemes')
const overridesRef = ref(null)
const tableRef = ref(null)
const instanceStats = reactive({ configuredInstances: 0, totalSchemes: 0 })

const rows = ref([])
const busy = ref(false)
const saving = ref(false)
const dialog = ref(false)

const keywordFilter = ref('')
const productFilter = ref('')
const roleFilter = ref('')
const scenarioFilter = ref('')
const statusFilter = ref('')

const previewOpen = ref(false)
const previewRow = ref(null)
const detailOpen = ref(false)
const detailRow = ref(null)

const importDialogOpen = ref(false)
const importRaw = ref('')
const importMode = ref('CREATE_ONLY')
const importing = ref(false)

const selectedRows = ref([])
const batchBusy = ref(false)
const statusBusyId = ref('')
const removingId = ref('')
const fieldSuggestions = ref([])
const conversionRow = ref(null)
const copyFrom = ref(null)

const form = reactive({
  priorityDisplaySource: '',
  templateIdShort: '',
  keywordNames: [],
  id: '',
  productId: 'detla',
  role: 'ADMIN',
  scenario: 'new_order',
  name: '',
  templateHint: '',
  fields: [],
  url: '',
  miniAppId: '',
  miniPagepath: '',
  status: 'DRAFT'
})

const stats = computed(() => {
  const defaults = rows.value.filter(r => r.source === 'DEFAULT').length
  const activeCustom = rows.value.filter(r => r.source !== 'DEFAULT' && r.status === 'ACTIVE').length
  const inactiveCustom = rows.value.filter(r => r.source !== 'DEFAULT' && r.status !== 'ACTIVE').length
  return { total: rows.value.length, defaults, activeCustom, inactiveCustom }
})

const hasActiveFilters = computed(() =>
  Boolean(keywordFilter.value.trim() || productFilter.value || roleFilter.value || scenarioFilter.value || statusFilter.value)
)

const visibleRows = computed(() => {
  const q = keywordFilter.value.trim().toLowerCase()
  return rows.value.filter(row => {
    if (productFilter.value && row.product_id !== productFilter.value) return false
    if (roleFilter.value && row.role !== roleFilter.value) return false
    if (scenarioFilter.value && row.scenario !== scenarioFilter.value) return false
    if (statusFilter.value === 'DEFAULT' && row.source !== 'DEFAULT') return false
    if (statusFilter.value && statusFilter.value !== 'DEFAULT' && (row.source === 'DEFAULT' || row.status !== statusFilter.value)) return false
    if (!q) return true
    const text = [
      row.name,
      row.product_name,
      roleLabel(row.role),
      scenarioLabel(row.scenario),
      row.template_hint,
      row.templateIdShort,
      row.url,
      ...(row.keywordNames || []),
      ...(row.fieldSuggestions || []).map(f => `${f.label} ${f.source} ${SOURCE_LABELS.get(f.source) || ''}`),
      ...Object.entries(row.fields || {}).map(([k, v]) => `${k} ${v} ${SOURCE_LABELS.get(v) || ''}`)
    ].filter(Boolean).join(' ').toLowerCase()
    return text.includes(q)
  })
})

const hasDefault = row => hasDefaultScope(row)
const semantic = computed(() => form.productId === 'detla' && (!form.id || form.mappingMode === 'SEMANTIC'))
const priorityOptions = computed(() => uniqueMappedSources(form.fields.map(field => field.source.trim())))
const sourceLabels = SOURCE_LABELS
watch(priorityOptions, options => {
  if (!options.includes(form.priorityDisplaySource)) form.priorityDisplaySource = ''
})

const scopeLocked = computed(() => Boolean(form.id || fieldSuggestions.value.length))
const sourceGroups = computed(() => buildGroupedSources(form.productId, form.role, form.scenario))
const detailPreviewRows = computed(() => buildMessagePreviewRows(detailRow.value))
const parsedImport = computed(() => parseImportPayload(importRaw.value))

function roleLabel(value) { return ROLE_LABELS[value] || value }
function scenarioLabel(value) { return SCENARIO_LABELS[value] || value }

function resetFilters() {
  keywordFilter.value = ''
  productFilter.value = ''
  roleFilter.value = ''
  scenarioFilter.value = ''
  statusFilter.value = ''
}

function onInstancesUpdated(list) {
  const configured = list.filter(i => i.schemeCount > 0)
  instanceStats.configuredInstances = configured.length
  instanceStats.totalSchemes = configured.reduce((sum, i) => sum + i.schemeCount, 0)
}

function onSelectionChange(selection) {
  selectedRows.value = selection.filter(row => row.source !== 'DEFAULT')
}

function clearSelection() {
  tableRef.value?.clearSelection()
  selectedRows.value = []
}

const readOnce = ref(false)
const readError = ref('')
async function load() {
  busy.value = true
  readError.value = ''
  try {
    rows.value = await props.api('/wechat-template-schemes')
    readOnce.value = true
    if (detailOpen.value && detailRow.value) {
      const refreshed = rows.value.find(r => r.id === detailRow.value.id)
      if (refreshed) detailRow.value = refreshed
      else detailOpen.value = false
    }
  } catch (error) {
    readError.value = error?.message || '模板方案加载失败'
  } finally {
    busy.value = false
  }
}

async function loadAll() {
  await Promise.all([load(), overridesRef.value?.loadList?.()])
}

function open(row = null) {
  copyFrom.value = null
  const isDefault = row?.source === 'DEFAULT'
  fieldSuggestions.value = isDefault ? row.fieldSuggestions : []
  Object.assign(form, {
    priorityDisplaySource: row?.priorityDisplaySource ?? '',
    mappingMode: row?.mappingMode,
    expectedVersion: row?.version,
    templateIdShort: '',
    keywordNames: [],
    id: '',
    productId: row?.product_id || props.products[0]?.id || 'detla',
    role: roleFilter.value || 'ADMIN',
    scenario: 'new_order',
    name: '',
    templateHint: '',
    fields: [],
    url: '',
    miniAppId: '',
    miniPagepath: '',
    status: 'DRAFT'
  }, row ? {
    id: isDefault ? '' : row.id,
    productId: row.product_id,
    role: row.role,
    scenario: row.scenario,
    name: row.name,
    templateHint: row.template_hint || '',
    templateIdShort: row.templateIdShort,
    keywordNames: [...row.keywordNames],
    fields: row.mappingMode === 'SEMANTIC'
      ? row.fieldSuggestions.map(x => ({ ...x }))
      : Object.entries(row.fields || {}).map(([key, source]) => ({ key, source })),
    url: row.url || '',
    miniAppId: row.miniprogram?.appid || '',
    miniPagepath: row.miniprogram?.pagepath || '',
    status: isDefault ? 'DRAFT' : row.status
  } : {})
  if (!form.fields.length && form.status !== 'DISABLED') form.fields = [{ key: '', label: '', type: '', source: '' }]
  dialog.value = true
}

function canCopyTo(scenario) {
  if (!scenario || !copyFrom.value) return false
  if (!wechatRoleApplies(form.productId, form.role, scenario)) return false
  if (copyFrom.value.role === form.role && copyFrom.value.scenario === scenario) return false
  return !rows.value.some(r => r.product_id === form.productId && r.role === form.role && r.scenario === scenario && r.source !== 'DEFAULT')
}

function copyScheme(row) {
  open(row)
  copyFrom.value = { role: row.role, scenario: row.scenario }
  fieldSuggestions.value = []
  Object.assign(form, { id: '', expectedVersion: undefined, status: 'DRAFT', scenario: '', name: row.name.slice(0, 75) + '（副本）' })
  if (row.source === 'DEFAULT') {
    form.keywordNames = row.fieldSuggestions.map(f => f.label)
    form.fields = row.fieldSuggestions.map(({ label, type, source }) => ({ label, type, source }))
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

function moveField(index, offset) {
  const [item] = form.fields.splice(index, 1)
  form.fields.splice(index + offset, 0, item)
}

function fillRecommendedFields() {
  if (form.scenario === 'staff_approved') {
    const preset = buildApprovalPresetScheme(form.role === 'USER' ? 'ADMIN' : form.role)
    form.templateIdShort ||= preset.templateIdShort
    form.keywordNames = [...preset.keywordNames]
    form.fields = preset.fieldSuggestions.map(({ label, type, source }) => ({ key: '', label, type, source }))
    if (!form.name.trim()) form.name = preset.name
    if (!form.templateHint.trim()) form.templateHint = preset.templateHint
    return
  }
  const suggestion = defaultWechatTemplateRows({ id: form.productId, name: '' }).find(
    r => r.role === form.role && r.scenario === form.scenario
  )
  if (!suggestion) return ElMessage.info('当前软件/角色/场景暂无默认推荐字段')
  form.keywordNames = suggestion.fieldSuggestions.map(f => f.label)
  form.fields = suggestion.fieldSuggestions.map(({ label, type, source }) => ({ key: '', label, type, source }))
  if (!form.name.trim()) form.name = suggestion.name
  if (!form.templateHint.trim()) form.templateHint = suggestion.template_hint
}

function clearFieldsAndKeywords() {
  form.keywordNames = []
  form.fields = [{ key: '', label: '', type: '', source: '' }]
}

function showPreview(row) {
  previewRow.value = row
  previewOpen.value = true
}

function openDetail(row) {
  detailRow.value = row
  detailOpen.value = true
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
    const body = {
      priorityDisplaySource: form.priorityDisplaySource,
      productId: form.productId,
      role: form.role,
      scenario: form.scenario,
      name: form.name,
      templateHint: form.templateHint,
      templateIdShort,
      keywordNames,
      fields,
      url: form.url,
      miniprogram: form.miniAppId ? { appid: form.miniAppId, pagepath: form.miniPagepath } : {},
      status: form.status
    }
    if (form.id) body.expectedVersion = form.expectedVersion
    if (semantic.value) {
      body.mappingMode = 'SEMANTIC'
      body.fieldSuggestions = semanticPlan(keywordNames, form.fields.map(({ label, type, source }) => ({ label, type, source })), sourceCatalog)
    }
    if (form.id) await props.api(`/wechat-template-schemes/${form.id}`, { method: 'PUT', body })
    else await props.api('/wechat-template-schemes', { method: 'POST', body })
    dialog.value = false
    ElMessage.success('模板方案已保存')
    await load()
  } catch (error) {
    ElMessage.error(error?.message || '模板方案保存失败')
  } finally {
    saving.value = false
  }
}

async function changeDetailStatus(row, targetStatus) {
  if (statusBusyId.value || row.source === 'DEFAULT') return
  statusBusyId.value = row.id
  try {
    const updated = await props.api(`/wechat-template-schemes/${row.id}/status`, {
      method: 'PATCH',
      body: { status: targetStatus, expectedVersion: row.version }
    })
    ElMessage.success(`状态已切换为「${STATUS_LABELS[updated.status] || updated.status}」`)
    await load()
  } catch (error) {
    ElMessage.error(error?.message || '状态更新失败')
  } finally {
    statusBusyId.value = ''
  }
}

async function toggleStatus(row, skipDisableConfirm = false) {
  const nextStatus = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
  if (nextStatus === 'DISABLED' && !skipDisableConfirm) {
    try {
      await ElMessageBox.confirm(`停用「${row.name}」后，客户端将不再接收本方案，也不会自动回退系统默认。`, '停用模板方案', {
        type: 'warning',
        confirmButtonText: '确认停用',
        cancelButtonText: '取消'
      })
    } catch { return }
  }
  await changeDetailStatus(row, nextStatus)
}

async function runBatch(action) {
  if (batchBusy.value || !selectedRows.value.length) return
  if (action === 'DELETE') {
    const resetCount = selectedRows.value.filter(hasDefault).length
    const deleteCount = selectedRows.value.length - resetCount
    const tip = `确定对选中的 ${selectedRows.value.length} 项执行移除操作？将恢复系统默认 ${resetCount} 项、彻底删除 ${deleteCount} 项。`
    try {
      await ElMessageBox.confirm(tip, '批量重置 / 删除', {
        type: 'warning',
        confirmButtonText: '确认执行',
        cancelButtonText: '取消'
      })
    } catch { return }
  }
  batchBusy.value = true
  try {
    const items = selectedRows.value.map(row => ({ id: row.id, expectedVersion: row.version }))
    const res = await props.api('/wechat-template-schemes/batch', {
      method: 'POST',
      body: { action, items }
    })
    const actionNames = { PUBLISH: '批量发布', DRAFT: '批量转草稿', DISABLE: '批量停用', DELETE: '批量重置/删除' }
    ElMessage.success(`${actionNames[action] || '操作'}完成（共 ${res.affected} 项）`)
    clearSelection()
    await load()
  } catch (error) {
    ElMessage.error(error?.message || '批量操作失败')
  } finally {
    batchBusy.value = false
  }
}

function exportSingleScheme(row) {
  const payload = serializeSchemesForExport([row])
  if (!payload.count) return ElMessage.info('系统默认方案无需导出')
  downloadJsonFile(`wechat-scheme-${row.role.toLowerCase()}-${row.scenario}.json`, payload)
}

function exportVisibleSchemes() {
  const custom = visibleRows.value.filter(row => row.source !== 'DEFAULT')
  if (!custom.length) return ElMessage.info('当前视图没有可导出的自定义模板方案')
  downloadJsonFile(`wechat-template-schemes-${new Date().toISOString().slice(0, 10)}.json`, serializeSchemesForExport(custom))
  ElMessage.success(`已导出 ${custom.length} 条自定义模板方案`)
}

function exportSelectedSchemes() {
  const payload = serializeSchemesForExport(selectedRows.value)
  if (!payload.count) return ElMessage.info('请先选择自定义方案')
  downloadJsonFile(`wechat-template-schemes-selected-${payload.count}.json`, payload)
}

function openImportDialog() {
  importRaw.value = ''
  importMode.value = 'CREATE_ONLY'
  importDialogOpen.value = true
}

function onImportFilePicked(event) {
  const file = event.target?.files?.[0]
  if (!file) return
  if (file.size > 128 * 1024) {
    ElMessage.warning('JSON 文件不能超过 128KB')
    event.target.value = ''
    return
  }
  const reader = new FileReader()
  reader.onload = () => { importRaw.value = String(reader.result || '') }
  reader.readAsText(file, 'utf-8')
  event.target.value = ''
}

async function submitImport() {
  if (importing.value || !parsedImport.value.ok) return
  importing.value = true
  try {
    const res = await props.api('/wechat-template-schemes/import', {
      method: 'POST',
      body: { mode: importMode.value, schemes: parsedImport.value.schemes }
    })
    importDialogOpen.value = false
    ElMessage.success(`导入成功：新增 ${res.created} 条，更新 ${res.updated} 条`)
    await load()
  } catch (error) {
    ElMessage.error(error?.message || '模板方案导入失败')
  } finally {
    importing.value = false
  }
}

async function remove(row) {
  if (removingId.value || row.source === 'DEFAULT') return
  const reset = hasDefault(row)
  const title = reset ? '重置为系统默认' : '删除模板方案'
  const subject = [row.product_name, roleLabel(row.role), scenarioLabel(row.scenario)].join(' / ')
  const message = reset
    ? `确定将「${subject}」恢复为系统默认方案？此操作会移除当前自定义配置，不会改动客户已手工保存的公众号映射。`
    : `确定删除「${row.name}」？该场景没有系统默认方案。`
  try {
    await ElMessageBox.confirm(message, title, {
      type: 'warning',
      confirmButtonText: reset ? '确认重置' : '确认删除',
      cancelButtonText: '取消'
    })
  } catch { return }
  if (removingId.value) return
  removingId.value = row.id
  try {
    await props.api(`/wechat-template-schemes/${row.id}`, { method: 'DELETE' })
    await load()
    ElMessage.success(reset ? '已恢复系统默认方案' : '模板方案已删除')
  } catch (error) {
    ElMessage.error(error?.message || (reset ? '重置失败' : '删除失败'))
  } finally {
    removingId.value = ''
  }
}

onMounted(load)
</script>

<style scoped>
.wechat-template-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.wechat-insight-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.insight-card.clickable { cursor: pointer; transition: border-color .16s ease, box-shadow .16s ease, transform .16s ease; }
.insight-card.clickable:hover { border-color: #d0d5dd; box-shadow: 0 4px 14px rgba(16,24,40,.06); transform: translateY(-1px); }
.template-tabs { background: #fff; border: 1px solid #eef0f4; border-radius: 14px; padding: 14px 20px 20px; }
.section-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 16px; margin-bottom: 14px; }
.filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; min-width: 0; flex: 1; }
.filter-search { width: min(260px, 100%); }
.filter-select { width: 120px; }
.count-badge { white-space: nowrap; }
.scheme-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex-shrink: 0; }
.batch-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; padding: 10px 14px; border: 1px solid #e4e7ec; border-radius: 10px; background: #f8f9fb; }
.batch-summary { font-size: 12px; color: #344054; }
.batch-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.name-cell { display: grid; gap: 3px; }
.name-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.mini-code { padding: 1px 6px; border-radius: 5px; background: #f2f4f7; color: #344054; font-size: 11px; }
.priority-note { margin-top: 2px; color: #98a2b3; font-size: 11px; }
.version-tag { margin-right: 4px; color: #667085; font-size: 12px; }
.row-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; }
.row-actions .el-button { margin: 0; }
.muted, .status-help { color: var(--el-text-color-secondary); font-size: 12px; }
.status-help { flex-basis: 100%; }
.field-summary { color: var(--el-text-color-secondary); font-size: 12px; }
.preview-copy { margin: 0; padding: 14px 16px; background: var(--el-fill-color-light); border-radius: 8px; color: var(--el-text-color-primary); line-height: 1.65; }
.scheme-form { display: grid; gap: 2px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.form-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.library-keywords { border: 0; padding: 0; margin: 0 0 18px; min-width: 0; }
.library-keywords legend { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 0; margin-bottom: 8px; font-size: 14px; }
.legend-actions { display: inline-flex; gap: 4px; }
.keyword-row { display: grid; grid-template-columns: minmax(0, 1fr) repeat(3, auto); align-items: center; gap: 4px; margin-bottom: 8px; }
.keyword-row .el-button { margin: 0; }
.field-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 6px 0 8px; font-size: 13px; font-weight: 700; }
.field-heading small { color: var(--el-text-color-secondary); font-size: 12px; font-weight: 400; }
.field-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; gap: 8px; margin-bottom: 8px; align-items: center; }
.field-row.semantic { grid-template-columns: repeat(3, minmax(0, 1fr)) auto; }
.field-ops { display: inline-flex; align-items: center; gap: 2px; }
.field-ops .el-button { margin: 0; }
.priority-item { margin-top: 12px; }
.detail-body { display: grid; gap: 16px; }
.detail-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.detail-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.detail-meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; margin: 0; padding: 14px 16px; border: 1px solid #eef0f4; border-radius: 10px; background: #fafbfc; }
.detail-meta-grid > div { display: grid; gap: 2px; min-width: 0; }
.detail-meta-grid dt { color: #98a2b3; font-size: 11px; }
.detail-meta-grid dd { margin: 0; color: #344054; font-size: 13px; overflow-wrap: anywhere; }
.wechat-mock-card { padding: 16px; border: 1px solid #e4e7ec; border-radius: 12px; background: #fff; box-shadow: 0 2px 8px rgba(16,24,40,.04); }
.wechat-mock-card header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid #f0f2f5; }
.wechat-mock-card header small { color: #98a2b3; font-size: 11px; }
.wechat-mock-card ul { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 8px; }
.wechat-mock-card li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; }
.wechat-mock-card li.priority { padding: 4px 8px; margin: 0 -8px; border-radius: 6px; background: #fffbeb; }
.mock-label { color: #667085; min-width: 84px; }
.mock-value { color: #17191d; font-weight: 500; }
.detail-footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; width: 100%; }
.import-body { display: grid; gap: 12px; }
.import-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.mode-switch { display: inline-flex; padding: 3px; border: 1px solid #e4e7ec; border-radius: 8px; background: #f2f4f7; gap: 2px; }
.mode-switch button { border: 0; border-radius: 6px; padding: 5px 11px; background: transparent; color: #475467; font-size: 12px; font-weight: 600; cursor: pointer; transition: background-color .15s ease, color .15s ease; }
.mode-switch button.active { background: #17191d; color: #fff; }
.file-upload-label { display: inline-flex; align-items: center; padding: 6px 12px; border: 1px solid #d0d5dd; border-radius: 8px; background: #fff; color: #344054; font-size: 12px; font-weight: 600; cursor: pointer; }
.file-upload-label input { display: none; }
.mobile-data-list { display: none; }
@media (max-width: 1000px) {
  .wechat-insight-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .desktop-only-table { display: none; }
  .mobile-data-list { display: block; }
  .template-tabs { padding: 12px 12px 16px; }
  .filter-select { width: calc(50% - 5px); }
  .detail-meta-grid { grid-template-columns: 1fr; }
}
@media (max-width: 560px) {
  .wechat-insight-grid { grid-template-columns: 1fr; }
  .section-head { align-items: stretch; flex-direction: column; }
  .filter-select { width: 100%; }
  .form-grid, .form-grid.three { grid-template-columns: 1fr; }
  .field-row, .field-row.semantic { grid-template-columns: minmax(0, 1fr); }
}
</style>
