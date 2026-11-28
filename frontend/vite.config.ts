import tailwind from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const proxy = { '/api': 'http://127.0.0.1:8000' }

export default defineConfig(({ mode }) => {
  const { VITE_SITE_URL } = loadEnv(mode, '.', 'VITE_')
  const socialImage = VITE_SITE_URL ? new URL('/patchreplay-og.png', VITE_SITE_URL).href : null

  return {
    plugins: [react(), tailwind(), {
      name: 'darwin-social-image',
      transformIndexHtml(html) {
        return socialImage ? {
          html: html.replace(/<meta property="og:image"[^>]*>/, ''),
          tags: [{ tag: 'meta', attrs: { property: 'og:image', content: socialImage } }],
        } : html
      },
    }],
    server: { host: '127.0.0.1', proxy },
    preview: { host: '127.0.0.1', proxy },
  }
})
