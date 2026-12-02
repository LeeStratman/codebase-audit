import { createRoot } from 'react-dom/client';

import App from '@/App';
import * as Router from '@/lib/router';
import { redirectLegacy } from '@/lib/router';
import '@/index.css';

// The views still in public/legacy/ call Router.format and Router.replace, and
// their mount() functions add document listeners, so no <StrictMode> (it would
// mount them twice) until they're ported.
window.Router = Router;
redirectLegacy();
initTips();

createRoot(document.getElementById('root')!).render(<App />);
