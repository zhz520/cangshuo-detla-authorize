import { ref, watch } from 'vue'

// CSS minifiers may serialize 180ms as .18s. WAAPI and timers require milliseconds.
export function motionMs(value) {
  const text = value.trim()
  return parseFloat(text) * (text.endsWith('ms') ? 1 : 1000)
}

export function feedbackDelay() {
  return motionMs(getComputedStyle(document.documentElement).getPropertyValue('--delta-motion-feedback'))
}

// Grace period affects presentation only; it never delays data or locks an action.
export function useReadFeedback(pending, delay = feedbackDelay) {
  const visible = ref(false)
  watch(pending, (reading, _, cleanup) => {
    visible.value = false
    if (reading) {
      const timer = setTimeout(() => { visible.value = true }, delay())
      cleanup(() => clearTimeout(timer))
    }
  }, { immediate: true, flush:'sync' })
  return visible
}
