import { installOriginals, originalStore } from "./originals.ts";
import { installRelease } from './release.ts';
import outputFilter from "./filter.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import partialOutput from "./partial.js";
import bashHeadTail from "./head-tail.js";

export default function output(pi: ExtensionAPI) {
  partialOutput(pi);
  bashHeadTail(pi);
  const originals = originalStore();
  installOriginals(pi, originals);
  installRelease(pi);
  outputFilter(pi, originals);
}
