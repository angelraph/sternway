// Durable tool journal: state/journal.jsonl with intent/done entries per side effect.
export type JournalPhase = "intent" | "done";

export interface JournalEntry {
  key: string;
  kind: string;
  phase: JournalPhase;
  ts: string;
  data?: Record<string, unknown>;
}
