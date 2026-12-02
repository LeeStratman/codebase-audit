import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from '@/App';
import { redirectLegacy } from '@/lib/router';
import '@/index.css';

redirectLegacy();

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
