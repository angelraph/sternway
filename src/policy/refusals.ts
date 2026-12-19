// Refusal decisions (SPEC section 8).
import type { RefusalCode } from "../types.js";

export interface Refusal {
  code: RefusalCode;
  detail: string;
}
