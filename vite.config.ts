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
      // OS em index.html; frame do emulador em emu.html próprio (sem React/CSS
      // do OS no caminho frio do iframe — BOOT-12). ?emu=1 em index.html segue
      // como compatibilidade de entrada direta.
      input: { main: 'index.html', emu: 'emu.html' },
      // BOOT-12/SITE-37: split só via dynamic import no frame (manualChunks
      // criou ciclo emu-pe<->emu-retro — medido e removido; orçamento a frio
      // do chunk público medido no relatório da rodada).
    },
  },
});
