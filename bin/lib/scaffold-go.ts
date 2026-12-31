import { GATE_2B_GO_CORE_FILES } from "./scaffold-go-core.ts";
import { GATE_2B_GO_HTTP_FILES } from "./scaffold-go-http.ts";
import { GATE_2B_GO_OBS_FILES } from "./scaffold-go-obs.ts";

export const GATE_2B_GO_FILES: Readonly<Record<string, string>> = {
  ...GATE_2B_GO_CORE_FILES,
  ...GATE_2B_GO_OBS_FILES,
  ...GATE_2B_GO_HTTP_FILES,
};
