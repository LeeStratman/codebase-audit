import { DEFAULT_THRESHOLDS } from '../detectors/index.ts';
import type { DetectionSettings } from '../detectors/index.ts';

export function detectionSettings(overrides: Partial<DetectionSettings> = {}): DetectionSettings {
  return { rules: [], thresholds: { ...DEFAULT_THRESHOLDS }, entryPoints: [], compositionRoots: [], testUses: new Set(), ...overrides };
}
