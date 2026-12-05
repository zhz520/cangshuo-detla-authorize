<template>
  <div v-if="error" class="read-error" role="alert">
    {{ loaded ? '刷新失败，保留上次数据：' : '读取失败：' }}{{ error }}
    <el-button :disabled="pending" @click="$emit('retry')">重试</el-button>
  </div>
  <div v-else-if="pending && !loaded" class="initial-read" :data-skeleton="layout" aria-busy="true">
    <div v-if="visible" class="page-loading" role="status">{{ label }}</div>
  </div>
  <div v-else-if="visible" class="read-refresh-anchor"><span class="read-refresh" role="status">正在刷新…</span></div>
</template>
<script setup>
import { useReadFeedback } from './read-feedback.js'
const props=defineProps({pending:Boolean,loaded:Boolean,error:String,layout:{type:String,default:'list'},label:{type:String,default:'正在加载…'}})
defineEmits(['retry'])
const visible=useReadFeedback(()=>props.pending)
</script>
