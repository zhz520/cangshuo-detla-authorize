// Safe for both the original schemes table and databases already upgraded.
export function ensureWechatTemplateLibrary(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(wechat_template_schemes)').all().map(row => row.name))
  for (const [name, fallback] of [['template_id_short', "''"], ['keyword_names', "'[]'"], ['field_suggestions', 'NULL'], ['priority_display_source', "''"]]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE wechat_template_schemes ADD COLUMN ${name} TEXT ${fallback === 'NULL' ? '' : 'NOT NULL'} DEFAULT ${fallback}`)
  }
}
