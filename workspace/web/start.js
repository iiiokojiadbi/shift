// Set the theme before the body can paint. The last configured default is
// only a hint for a reload until the settings request completes.
const view = new URLSearchParams(location.search).get('project') ?? localStorage.getItem('shift:last-project') ?? 'overview'
const key = `theme:${view}`
const choice = localStorage.getItem('shift:theme') || localStorage.getItem(key) || sessionStorage.getItem(key)
if (choice === 'dark' || choice === 'light') document.documentElement.dataset.theme = choice

// Keep the single app.js route served by existing workspace processes.
const start = () => {
  import('./main')
    .then(app => app.ready)
    .catch(error => {
      document.getElementById('error').textContent = error.message
    })
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
else start()
