// Shows a view that hasn't been ported to React yet: the old render() returns
// an HTML string and an optional mount() that wires up its controls.
import { useLayoutEffect, useRef } from 'react';

import { go } from '@/lib/router';

export function LegacyView({ output, renderKey }: { output: LegacyViewOutput; renderKey: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = ref.current!;
    setFileContext(null);
    root.innerHTML = output.html;
    output.mount?.(root, go);
    return () => { root.innerHTML = ''; };
    // renderKey changes on every navigation, including to the same address.
  }, [renderKey]);

  return <div ref={ref} className="legacy" />;
}
