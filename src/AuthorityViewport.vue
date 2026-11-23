<template>
  <section ref="viewport" class="content" :class="{ 'overview-content': page==='overview' }"
    :data-motion-page="page" :aria-busy="busy"><slot/></section>
</template>
<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { motionMs } from './read-feedback.js'
const props = defineProps({ page: String, busy: Boolean })
const viewport = ref(null)
let preference, entrance
function cancel() { entrance?.cancel(); entrance = null }
function enter() {
  cancel()
  if (!viewport.value || preference?.matches || !viewport.value.animate) return
  const style = getComputedStyle(viewport.value)
  entrance = viewport.value.animate([
    { opacity: .72, transform: 'translateY(' + style.getPropertyValue('--delta-motion-distance').trim() + ')' },
    { opacity: 1, transform: 'none' }
  ], { duration: motionMs(style.getPropertyValue('--delta-motion-enter')), easing: style.getPropertyValue('--delta-motion-ease').trim() })
}
function preferenceChanged() { if (preference.matches) cancel() }
onMounted(() => {
  preference = matchMedia('(prefers-reduced-motion: reduce)')
  preference.addEventListener('change', preferenceChanged)
  enter()
})
watch(() => props.page, enter, { flush:'post' })
onBeforeUnmount(() => { preference?.removeEventListener('change', preferenceChanged); cancel() })
</script>
