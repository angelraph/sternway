// Workflow backport-cell: prepare -> expose -> pick -> resolve -> verify -> register (SPEC section 5).
import type { OmegaWorkflow } from "@future-agi/omega-core/framework";

export type BackportCellStepId = "prepare" | "expose" | "pick" | "resolve" | "verify" | "register";

export type BackportCellWorkflow = OmegaWorkflow;
