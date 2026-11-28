import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // allow the temporary tunnel addresses (for testing on a phone)
  server: { allowedHosts: ['.trycloudflare.com'] },
})
