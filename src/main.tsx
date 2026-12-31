import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { startPwaAutoUpdate } from './lib/pwaUpdate';

// Web app instalado: marca para o CSS descer o topo (safe-area).
try {
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) document.documentElement.classList.add('yc-standalone');
} catch { /* navegador comum */ }

createRoot(document.getElementById('root')!).render(<App />);

startPwaAutoUpdate();
