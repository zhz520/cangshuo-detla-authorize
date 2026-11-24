export const types = ['thing','character_string','time','amount','phone_number','car_number','const']
const exact = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k=>Object.hasOwn(o,k))
const labelOK = s => typeof s === 'string' && s === s.trim() && s.length>0 && s.length<=64 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}{}<>]/u.test(s)
const norm = s=>s.normalize('NFKC').replace(/\s/gu,'').toLowerCase()
function check(ok,msg){if(!ok)throw new Error(msg)}
// Only a source that resolves to one mapped field can identify a display preference.
export function uniqueMappedSources(sources) {
  const counts = new Map()
  for (const source of sources) if (source) counts.set(source, (counts.get(source) || 0) + 1)
  return [...counts.keys()].filter(source => counts.get(source) === 1)
}

export function semanticPlan(names, suggestions, catalog){
  check(Array.isArray(names) && names.length>0 && names.length<=20 && names.every(labelOK) && new Set(names.map(norm)).size===names.length,'关键词缺失、重复或格式无效')
  check(Array.isArray(suggestions) && suggestions.length===names.length,'每个已选关键词须配置一个映射')
  const sources=new Set(catalog.map(x=>x.source)), byLabel=new Map()
  for(const x of suggestions){
    check(exact(x,['label','type','source']) && names.includes(x.label) && types.includes(x.type) && sources.has(x.source) && !byLabel.has(x.label),'请选择不重复的已选关键词、微信类型和目录数据源')
    byLabel.set(x.label,{label:x.label,type:x.type,source:x.source})
  }
  return names.map(name=>byLabel.get(name))
}
// Input order describes the actual account template; never use position to join old data sources.
export function conversionPlan(fields, preview, catalog){
  check(exact(preview,['schema','fields']) && preview.schema==='wechat-template-labels-v1' && Array.isArray(preview.fields),'只接受客户端导出的脱敏字段清单 v1')
  check(preview.fields.length>0 && preview.fields.length<=20 && preview.fields.length===Object.keys(fields).length,'实际目录必须完整覆盖原字段')
  const used=new Set(), suggestions=preview.fields.map(x=>{
    check(exact(x,['key','label','type']) && types.includes(x.type) && typeof x.key==='string' && new RegExp('^'+x.type+'[0-9]*$').test(x.key) && Object.hasOwn(fields,x.key) && !used.has(x.key),'变量名或微信类型不匹配，或变量重复')
    used.add(x.key)
    return {label:x.label,type:x.type,source:fields[x.key]}
  })
  const keywordNames=suggestions.map(x=>x.label)
  return {keywordNames,fieldSuggestions:semanticPlan(keywordNames,suggestions,catalog)}
}
