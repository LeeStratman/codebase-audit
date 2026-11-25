import { readFile } from 'node:fs/promises';
import type { ViewerAssets } from './types.ts';

const VIEWER_DIR = new URL('../../../dist/viewer/', import.meta.url);

export class ViewerNotBuiltError extends Error {
  override readonly name = 'ViewerNotBuiltError';
}

/** Reads the viewer bundle produced by `npm run build` */
export async function loadViewerAssets(): Promise<ViewerAssets> {
  try {
    const [script, styles] = await Promise.all([
      readFile(new URL('viewer.js', VIEWER_DIR), 'utf8'),
      readFile(new URL('viewer-styles.css', VIEWER_DIR), 'utf8'),
    ]);
    return { script, styles };
  } catch (error) {
    throw new ViewerNotBuiltError('The report viewer has not been built. Run `npm run build` first.', { cause: error });
  }
}
