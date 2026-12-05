// One automatic document reload per tab session, shared by both Vue entries.
window.addEventListener('vite:preloadError', () => {
  try {
    const key = 'authority:preload-reloaded'
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    location.reload()
  } catch {
    // Storage may be disabled. Let the caller display its manual recovery UI.
  }
})
