import { readFileSync } from 'node:fs'

// Only trusted, packaged CSS is inlined. Standalone transaction pages never load the SPA.
export const motionCss = readFileSync(new URL('./motion-v1.css', import.meta.url), 'utf8')
