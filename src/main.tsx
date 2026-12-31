import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { startPwaAutoUpdate } from './lib/pwaUpdate';

createRoot(document.getElementById('root')!).render(<App />);

startPwaAutoUpdate();
