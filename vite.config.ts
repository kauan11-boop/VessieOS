import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// COOP + COEP (credentialless): habilita crossOriginIsolated/SharedArrayBuffer
// para WebAssembly multithread e WebGPU em dev/preview. Em hospedagem estática
// de produção, configure os mesmos headers no servidor (ver README).
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

// base './' mantém o build funcionando em subcaminho (GitHub Pages de projeto).
export default defineConfig({
  plugins: [react()],
  base: './',
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  build: {
    rollupOptions: {
      // Entrada ÚNICA: index.html (modo ?emu=1 é o frame do emulador).
      input: { main: 'index.html' },
    },
  },
});
