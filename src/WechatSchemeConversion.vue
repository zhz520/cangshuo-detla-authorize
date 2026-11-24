<template>
  <el-dialog :model-value="!!row" title="转换固定变量映射" width="min(640px,96vw)" append-to-body @close="$emit('close')">
    <template v-if="row">
      <el-form-item label="所选公众号模板的脱敏字段清单"><el-input v-model="raw" type="textarea" :rows="4" maxlength="8192" aria-label="脱敏字段清单" /></el-form-item>
      <el-button @click="preview">预览转换</el-button>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="plan">
        <p>原关键词顺序：{{ row.keywordNames.join(' → ') || '未配置' }}</p>
        <p>转换后关键词顺序：{{ plan.keywordNames.join(' → ') }}</p>
        <el-table :data="lines" row-key="key"><el-table-column prop="key" label="原变量"/><el-table-column prop="label" label="实际关键词"/><el-table-column prop="type" label="微信类型"/><el-table-column prop="source" label="保留的数据源"/></el-table>
        <el-checkbox v-model="confirmed">已核对所选公众号目录，确认替换此方案 v{{ row.version }} 的固定映射</el-checkbox>
      </template>
    </template>
    <template #footer><el-button @click="$emit('close')">取消</el-button><el-button type="primary" :disabled="!confirmed || !plan" :loading="saving" @click="apply">确认转换</el-button></template>
  </el-dialog>
</template>
<script setup>
import {ref,watch} from 'vue'
import catalog from '../server/wechat-notification-sources.json'
import {conversionPlan} from '../server/wechat-semantic-plan.mjs'
const props=defineProps({row:Object,api:Function}),emit=defineEmits(['close','saved'])
const raw=ref(''),doc=ref(null),plan=ref(null),lines=ref([]),confirmed=ref(false),saving=ref(false),error=ref('')
function reset(){doc.value=null;plan.value=null;lines.value=[];confirmed.value=false;error.value=''}
watch(()=>props.row,()=>{raw.value='';reset()})
watch(raw,reset,{flush:'sync'})
function preview(){reset();try{
  let data
  try{data=JSON.parse(raw.value)}catch{throw new Error('清单不是有效的 JSON')}
  const result=conversionPlan(props.row.fields,data,catalog)
  doc.value=data;plan.value=result;lines.value=data.fields.map(x=>({...x,source:props.row.fields[x.key]}))
}catch(e){error.value=e.message}}
async function apply(){if(saving.value||!confirmed.value||!plan.value)return;saving.value=true
 try {await props.api('/wechat-template-schemes/'+props.row.id+'/convert',{method:'POST',body:{expectedVersion:props.row.version,confirmed:true,preview:doc.value}});emit('saved')}
 catch(e){confirmed.value=false;error.value=e.message||'转换失败，请重新核对'}finally{saving.value=false}}
</script>
