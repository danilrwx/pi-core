import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import skeleton from './skeleton.js';
import lsp from './lsp-entry.js';

export default function codeIntelligence(pi: ExtensionAPI) {
  skeleton(pi);
  lsp(pi);
}
