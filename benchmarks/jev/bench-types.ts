import type { ClassifierContext } from '@earendil-works/pi-ai';
import type { Feature } from '../../extensions/lib/classifier-config.ts';

export interface BenchCase {
  id: string;
  feature: Feature;
  split: 'calibration' | 'validation';
  request: ClassifierContext;
  key: string;
  expected: boolean;
  positive?: string[];
}
