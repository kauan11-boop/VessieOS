import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { installEmuRenderApi } from './os/emuRenderApi';
import './styles.css';
import './styles/ported/desktop-main.css';

// Entrada ÚNICA (index.html): sem ?emu=1 → sistema operacional React;
// com ?emu=1 → frame isolado do emulador (iframe sandboxado, mesmo documento);
// com #access_token / ?code= / ?error= / ?erro= → página Erro (callback OAuth).
const params = new URLSearchParams(location.search);
const isCallback = location.hash.includes('access_token') || params.has('code') || params.has('error');
if (params.has('emu')) {
  document.getElementById('root')?.remove();
  const canvas = document.getElementById('screen');
  if (canvas) canvas.hidden = false;
  document.title = 'VessieOS Emulator Frame';
  void import('./frame/emulator-main').catch((err: unknown) => {
    // BOOT-04: falha de import do frame vira erro nomeado ao pai, nunca mudez.
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    console.error('[emu-frame] falha ao importar o frame do emulador', err);
    const k = params.get('k') ?? '';
    try {
      parent.postMessage(
        { token: k, type: 'emu:log', payload: { level: 'error', msg: `Frame do emulador falhou ao iniciar: ${msg}` } },
        location.origin,
      );
    } catch { /* pai inacessível: o erro já foi ao console do frame */ }
  });
} else if (isCallback || params.has('erro')) {
  document.title = 'VessieOS · Conectando ao provedor';
  void import('./components/Erro').then(({ Erro }) => {
    createRoot(document.getElementById('root')!).render(<Erro />);
  });
} else {
  // API interna/externa do emulador (window.VessieOS.emu + postMessage same-origin).
  installEmuRenderApi();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
