import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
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
  void import('./frame/emulator-main');
} else if (isCallback || params.has('erro')) {
  document.title = 'VessieOS · Conectando ao Discord';
  void import('./components/Erro').then(({ Erro }) => {
    createRoot(document.getElementById('root')!).render(<Erro />);
  });
} else {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
