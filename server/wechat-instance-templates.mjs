import { wechatRoleApplies } from './wechat-template-defaults.mjs'
import { randomUUID } from 'node:crypto'
import { semanticPlan, uniqueMappedSources } from './wechat-semantic-plan.mjs'
import sourceCatalog from './wechat-notification-sources.json' with { type: 'json' }
import { fail } from './store.mjs'

const roles = ['ADMIN', 'CS', 'PLAYER', 'USER']
const scenarios = ['new_order', 'order_status', 'refund_status', 'complaint_status', 'staff_review', 'staff_approved']
const scope = scheme => `${scheme.role}:${scheme.scenario}`

export class WechatInstanceTemplates {
  constructor(db) { this.db = db }

  ensureSchema() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS wechat_instance_template_sets (
      instance_id TEXT PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision >= 1),
      schemes_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`)
  }

  list() {
    return this.db.prepare(`SELECT i.id, i.name AS instance_name, i.runtime_tenant_id, i.domains, i.created_at,
      c.id AS customer_id, c.name AS customer_name, p.id AS project_id, p.name AS project_name, p.status AS project_status,
      s.revision, s.schemes_json, s.updated_at
      FROM instances i
      JOIN projects p ON p.id=i.project_id
      JOIN customers c ON c.id=i.customer_id
      LEFT JOIN wechat_instance_template_sets s ON s.instance_id=i.id
      WHERE p.product_id='detla'
      ORDER BY CASE WHEN s.revision IS NOT NULL AND s.schemes_json <> '[]' THEN 0 ELSE 1 END,
        COALESCE(s.updated_at, i.created_at) DESC`).all().map(row => {
      const schemes = row.schemes_json ? JSON.parse(row.schemes_json) : []
      return {
        instanceId: row.id,
        instanceName: row.instance_name,
        customerId: row.customer_id,
        customerName: row.customer_name,
        projectId: row.project_id,
        projectName: row.project_name,
        runtimeTenantId: row.runtime_tenant_id || '',
        domains: JSON.parse(row.domains || '[]'),
        active: row.project_status === 'ACTIVE',
        revision: row.revision ?? 0,
        schemes,
        schemeCount: schemes.length,
        updatedAt: row.updated_at ?? null
      }
    })
  }

  get(instanceId) {
    const target = this.db.prepare('SELECT i.domains,p.status FROM instances i JOIN projects p ON p.id=i.project_id WHERE i.id=? AND p.product_id=?').get(instanceId, 'detla')
    if (!target) fail('电竞实例不存在', 404)
    const row = this.db.prepare('SELECT revision,schemes_json FROM wechat_instance_template_sets WHERE instance_id=?').get(instanceId)
    return { instanceId, domains: JSON.parse(target.domains), active: target.status === 'ACTIVE',
      revision: row?.revision ?? 0, schemes: row ? JSON.parse(row.schemes_json) : [] }
  }

  replace(instanceId, body, actor) {
    const { expectedRevision, confirmDomain, schemes } = body ?? {}
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !Array.isArray(schemes) || schemes.length > 20) fail('请提供实例方案列表和当前版本')
    const normalized = schemes.map(scheme => this.validate(scheme))
    if (new Set(normalized.map(scope)).size !== normalized.length) fail('实例方案不能包含重复角色和场景')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.get(instanceId)
      if (!current.active || typeof confirmDomain !== 'string' || !current.domains.includes(confirmDomain)) fail('实例域名或状态不匹配', 409)
      if (current.revision !== expectedRevision) fail('实例方案版本已变化，请重新加载', 409)
      const old = new Map(current.schemes.map(scheme => [scope(scheme), scheme]))
      const revision = current.revision + 1
      const next = normalized.map(scheme => {
        const entry = old.get(scope(scheme))
        // Re-publishing the same plan must not trigger another provisioning attempt.
        if (entry) {
          const { id, version, ...previous } = entry
          if (JSON.stringify(previous) === JSON.stringify(scheme)) return entry
        }
        return { ...scheme, id: entry?.id ?? randomUUID(), version: revision }
      })
      if (next.length === current.schemes.length && next.every(entry => entry === old.get(scope(entry)))) {
        this.db.exec('COMMIT')
        return current
      }
      const stamp = new Date().toISOString()
      this.db.prepare(`INSERT INTO wechat_instance_template_sets VALUES (?,?,?,?)
        ON CONFLICT(instance_id) DO UPDATE SET revision=excluded.revision,schemes_json=excluded.schemes_json,updated_at=excluded.updated_at`)
        .run(instanceId, revision, JSON.stringify(next), stamp)
      this.db.prepare('INSERT INTO audit(actor,action,target,detail,created_at) VALUES (?,?,?,?,?)')
        .run(actor, 'REPLACE_WECHAT_INSTANCE_TEMPLATES', instanceId, JSON.stringify({ revision, scopes: next.map(scope) }), stamp)
      this.db.exec('COMMIT')
      return { ...current, revision, schemes: next }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  validate(value) {
    const { role, scenario, name, templateHint, templateIdShort, keywordNames, fieldSuggestions,
      priorityDisplaySource = '' } = value ?? {}
    if (!roles.includes(role) || !scenarios.includes(scenario)) fail('角色或场景不正确')
    if (!wechatRoleApplies('detla',role,scenario)) fail('人员审核只供管理员、客服或打手，不能为客户角色配置')
    if (typeof name !== 'string' || !name.trim() || name.length > 80 ||
        typeof templateHint !== 'string' || !templateHint.trim() || templateHint.length > 160 ||
        typeof templateIdShort !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(templateIdShort)) fail('请填写方案名称、真实模板标题和模板库短编号')
    let suggestions
    try { suggestions = semanticPlan(keywordNames, fieldSuggestions, sourceCatalog) }
    catch (error) { fail(error.message) }
    const approvalSources = suggestions.map(item => item.source).filter(source => ['approvalOperator','approvalTime'].includes(source))
    if (scenario === 'staff_approved') {
      if (role === 'USER' || suggestions.length !== 2 ||
          !suggestions.some(item => item.label === '审批人' && item.source === 'approvalOperator' && item.type === 'thing') ||
          !suggestions.some(item => item.label === '审批时间' && item.source === 'approvalTime' && item.type === 'time'))
        fail('审批通过只供管理员、客服或打手，须按实际模板映射审批人和审批时间')
    } else if (approvalSources.length || templateIdShort === '52838') fail('审批通过模板不能用于其他事件')
    if (priorityDisplaySource !== '' && !uniqueMappedSources(suggestions.map(item => item.source)).includes(priorityDisplaySource)) fail('优先展示字段必须在本方案中只映射一次')
    return { role, scenario, name: name.trim(), templateHint: templateHint.trim(), templateIdShort,
      keywordNames, fieldSuggestions: suggestions, priorityDisplaySource }
  }

  apply(instanceId, productId, shared) {
    if (!instanceId || productId !== 'detla') return shared
    const set = this.db.prepare(`SELECT s.schemes_json FROM wechat_instance_template_sets s
      JOIN instances i ON i.id=s.instance_id JOIN projects p ON p.id=i.project_id
      WHERE s.instance_id=? AND p.product_id=? AND p.status='ACTIVE'`).get(instanceId, productId)
    if (!set) return shared
    const scoped = JSON.parse(set.schemes_json)
    if (!scoped.length) return shared
    const merged = new Map(shared.map(scheme => [scope(scheme), scheme]))
    for (const scheme of scoped) {
      const previous = merged.get(scope(scheme))
      merged.set(scope(scheme), { ...scheme, fields: {}, url: previous?.url ?? '',
        miniprogram: previous?.miniprogram ?? {}, source: 'CUSTOM', mappingMode: 'SEMANTIC' })
    }
    return [...merged.values()].sort((a, b) => a.role.localeCompare(b.role) || a.scenario.localeCompare(b.scenario))
  }
}
