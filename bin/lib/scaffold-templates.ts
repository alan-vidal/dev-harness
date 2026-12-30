import { GATE_2B_CORE_FILES, ROLES_LEAST_PRIVILEGE_SQL } from "./scaffold-templates-core.ts";
import { GATE_2B_ERRORS_AUTH_FILES } from "./scaffold-templates-errors.ts";
import { GATE_2B_HTTP_FILES } from "./scaffold-templates-http.ts";

export { ROLES_LEAST_PRIVILEGE_SQL };

export const GATE_2B_FILES: Readonly<Record<string, string>> = {
  ...GATE_2B_CORE_FILES,
  ...GATE_2B_ERRORS_AUTH_FILES,
  ...GATE_2B_HTTP_FILES,
};
