import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import watch from './read-watch.js';
import checkpoint from './checkpoint.js';

export default function workspace(pi: ExtensionAPI) {
  watch(pi);
  checkpoint(pi);
}
