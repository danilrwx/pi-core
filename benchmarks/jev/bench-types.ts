import type { ClassifierContext } from '@earendil-works/pi-ai';
import type { Feature as LiveFeature } from '../../extensions/lib/classifier-config.ts';

// Keep the historical routing cases comparable without registering a live feature.
export type Feature = LiveFeature | 'orchestrator';

export interface BenchCase {
  id: string;
  feature: Feature;
  split: 'calibration' | 'validation';
  request: ClassifierContext;
  key: string;
  expected: boolean;
  positive?: string[];
}
