<template>
  <div v-if="error" role="alert">
    {{ loaded ? '刷新失败，保留上次数据：' : '读取失败：' }}{{ error }}
    <el-button :disabled="pending" @click="$emit('retry')">重试</el-button>
  </div>
  <div v-else-if="pending && !loaded" class="initial-read" :aria-busy="pending">
    <div v-if="visible" class="page-loading" role="status">正在加载…</div>
  </div>
  <span v-else-if="visible" role="status">正在刷新…</span>
</template>
<script setup>
import { useReadFeedback } from './read-feedback.js'
const props=defineProps({pending:Boolean,loaded:Boolean,error:String})
defineEmits(['retry'])
const visible=useReadFeedback(()=>props.pending)
</script>
