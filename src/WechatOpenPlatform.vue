<template>
  <section class="workspace-panel open-platform">
    <header class="workspace-panel-head">
      <div class="workspace-panel-title"><h2>第三方平台接入</h2></div>
      <el-tag v-if="loaded" :type="status.ready ? 'success' : status.enabled ? 'warning' : 'info'">
        {{ !status.enabled ? '未启用' : status.ready ? '可扫码授权' : '尚未就绪' }}
      </el-tag>
    </header>
    <ReadRegion :pending="loading" :loaded="loaded" :error="readError" @retry="load"/>
    <div :aria-busy="loading" class="open-body">
      <el-form v-if="loaded" label-position="top" @submit.prevent="save">
        <div class="open-fields">
          <el-form-item label="第三方平台 AppID"><el-input v-model.trim="form.appId" maxlength="18" /></el-form-item>
          <el-form-item label="第三方平台 AppSecret"><el-input v-model="form.appSecret" type="password" :placeholder="secretHint(status.secretSaved)" autocomplete="new-password" /></el-form-item>
          <el-form-item label="消息校验 Token"><el-input v-model="form.token" type="password" :placeholder="secretHint(status.tokenSaved)" autocomplete="new-password" /></el-form-item>
          <el-form-item label="消息加解密密钥 EncodingAESKey"><el-input v-model="form.aesKey" type="password" :placeholder="secretHint(status.aesKeySaved)" autocomplete="new-password" /></el-form-item>
        </div>
        <el-switch v-model="form.enabled" active-text="允许客户扫码授权" />
        <div class="open-actions"><el-button native-type="submit" type="primary" :loading="saving">保存配置</el-button><el-button :disabled="saving || loading" @click="load">刷新状态</el-button></div>
      </el-form>
      <dl v-if="loaded && status.originConfigured" class="open-details">
        <dt>授权发起页域名</dt><dd>{{ status.authorizationDomain }}</dd>
        <dt>授权事件接收配置</dt><dd><code>{{ status.callbackUrl }}</code> <el-button link aria-label="复制授权事件接收地址" @click="copyUrl(status.callbackUrl)">复制</el-button></dd>
        <dt>消息与事件接收配置</dt><dd><code>{{ status.messageCallbackUrl }}</code> <el-button link aria-label="复制消息与事件接收地址" @click="copyUrl(status.messageCallbackUrl)">复制</el-button></dd>
        <dt>最近收到微信票据</dt><dd>{{ status.ticketReceivedAt ? new Date(status.ticketReceivedAt).toLocaleString('zh-CN') : '尚未收到' }}</dd>
        <dt>最近收到公众号事件</dt><dd>{{ status.messageReceivedAt ? new Date(status.messageReceivedAt).toLocaleString('zh-CN') : '尚未收到' }}</dd>
      </dl>
      <p v-if="loaded && !status.originConfigured" role="alert">需在授权中心部署配置 AUTHORITY_PUBLIC_URL（公网 HTTPS 根地址）。</p>
      <p v-else-if="loaded && status.enabled && !status.ready" role="status">{{ status.reason }}</p>
      <p v-if="loaded && status.originConfigured">微信表单已选 HTTPS 时，输入地址时去掉开头的 https://；消息回调中的 <code>$APPID$</code> 原样保留。</p>
    </div>
  </section>
</template>

<script setup>
import ReadRegion from './ReadRegion.vue'
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'

const props = defineProps({ api: { type:Function, required:true } })
const loading=ref(false), saving=ref(false), loaded=ref(false)
const status=reactive({})
const form=reactive({appId:'', appSecret:'', token:'', aesKey:'', enabled:false})
const secretHint = saved => saved ? '已保存，留空不修改' : '必填'
function apply(data) {
  Object.assign(status,data)
  Object.assign(form,{appId:data.appId,enabled:data.enabled,appSecret:'',token:'',aesKey:''})
  loaded.value=true
}
const readError = ref('')
async function load() {
  loading.value=true
  readError.value = ''
  try { apply(await props.api('/wechat-open-platform')) }
  catch (error) { readError.value = error.message }
  finally { loading.value=false }
}
async function save() {
  if (saving.value) return
  saving.value=true
  try {
    apply(await props.api('/wechat-open-platform',{method:'PUT',body:{...form}}))
    ElMessage.success('微信开放平台配置已保存')
  } catch (error) { ElMessage.error(error.message) }
  finally { saving.value=false }
}
async function copyUrl(url) {
  try { await navigator.clipboard.writeText(url); ElMessage.success('回调地址已复制') }
  catch { ElMessage.warning('复制失败，请手动复制') }
}
onMounted(load)
</script>

<style scoped>
.open-body{padding:24px}
.open-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px}
.open-actions{margin-top:16px}
.open-details{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:baseline;gap:12px 20px;margin:24px 0 0}
.open-details dd{margin:0;overflow-wrap:anywhere}
.open-body p{color:var(--el-text-color-secondary);margin:16px 0 0}
@media(max-width:640px){.open-fields,.open-details{grid-template-columns:1fr}.open-body{padding:16px}}
</style>
