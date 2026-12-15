import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import handoff from "./handoff.js";
import sessionQuery from "./query.js";

export default function sessions(pi: ExtensionAPI) {
  handoff(pi);
  sessionQuery(pi);
}
