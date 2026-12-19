// Workflow trace-fix: bounds -> bisect -> attribute -> ranges (SPEC section 5a).
import type { OmegaWorkflow } from "@future-agi/omega-core/framework";

export type TraceFixStepId = "bounds" | "bisect" | "attribute" | "ranges";

export type TraceFixWorkflow = OmegaWorkflow;
