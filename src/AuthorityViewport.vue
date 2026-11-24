<template>
  <section ref="viewport" class="content" :class="{ 'overview-content': page==='overview' }"
    :data-motion-page="page" :aria-busy="busy"><slot/></section>
</template>
<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { motionMs } from './read-feedback.js'
const props = defineProps({ page: String, busy: Boolean })
const viewport = ref(null)
let preference, entrance, previousIndex
function cancel() { entrance?.cancel(); entrance = null }
function enter(kind) {
  const index = window.navigation?.currentEntry?.index
  if (index != null && previousIndex != null && index < previousIndex) kind = "back"
  previousIndex = index
  cancel()
  if (!viewport.value || preference?.matches || !viewport.value.animate) return
  const style = getComputedStyle(viewport.value)
  const offset = kind === "back" ? "translate3d(-10px,0,0)" : kind === "tab" ? "translate3d(0,4px,0)" : "translate3d(0,8px,0)"
  entrance = viewport.value.animate([
    { opacity: .78, transform: offset },
    { opacity: 1, transform: 'none' }
  ], { duration: motionMs(style.getPropertyValue('--delta-motion-' + kind)), easing: style.getPropertyValue('--delta-motion-ease').trim() })
}
function preferenceChanged() { if (preference.matches) cancel() }
onMounted(() => {
  preference = matchMedia('(prefers-reduced-motion: reduce)')
  preference.addEventListener('change', preferenceChanged)
  enter("enter")
})
watch(() => props.page, () => enter("tab"), { flush:'post' })
onBeforeUnmount(() => { preference?.removeEventListener('change', preferenceChanged); cancel() })
</script>
