import './recover-preload.js'
document.querySelector('.authority-boot a').addEventListener('click', event => {
  event.preventDefault()
  location.reload()
})
import('./authority-ui.js').catch(() => {
  const status = document.querySelector('.authority-boot [role="status"]')
  if (status) {
    status.setAttribute('role','alert')
    status.textContent='运营中心加载失败，请检查网络后重试。'
  }
})
