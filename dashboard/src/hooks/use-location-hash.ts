import { useSyncExternalStore } from 'react';

import { redirectLegacy } from '@/lib/router';

// Each hashchange bumps the counter, so navigating to the address already shown
// (Router.go does that to re-render) still produces a new snapshot.
let changes = 0;

function subscribe(onChange: () => void) {
  const handler = () => { redirectLegacy(); changes++; onChange(); };
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}

/** The URL hash and a key that changes on every navigation. */
export function useLocationHash(): { hash: string; key: string } {
  const key = useSyncExternalStore(subscribe, () => `${changes}|${location.hash}`);
  return { hash: key.slice(key.indexOf('|') + 1), key };
}
