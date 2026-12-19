// Durable tool journal: state/journal.jsonl with intent/done entries per side effect.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appendLineDurable, isMissingFile, parseJsonLines } from "./fsutil.js";

export type JournalPhase = "intent" | "done";

export interface JournalEntry {
  key: string;
  kind: string;
  phase: JournalPhase;
  ts: string;
  data?: Record<string, unknown>;
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<JournalEntry>;
  return (
    typeof entry.key === "string" &&
    typeof entry.kind === "string" &&
    typeof entry.ts === "string" &&
    (entry.phase === "intent" || entry.phase === "done")
  );
}

/**
 * Append-only journal. Every append is one line, fsynced before the promise resolves.
 * A torn last line (crash mid-append) is skipped on read.
 */
export class Journal {
  readonly path: string;
  private readonly now: () => Date;

  constructor(stateRoot: string, now: () => Date = () => new Date()) {
    this.path = join(stateRoot, "journal.jsonl");
    this.now = now;
  }

  async entries(): Promise<JournalEntry[]> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
    return parseJsonLines(text).filter(isJournalEntry);
  }

  /** Record that a side effect is about to happen. */
  async recordIntent(key: string, kind: string, data?: Record<string, unknown>): Promise<JournalEntry> {
    return this.append({ key, kind, phase: "intent" }, data);
  }

  /** Record that the side effect for `key` completed; the kind is taken from its intent. */
  async recordDone(key: string, data?: Record<string, unknown>): Promise<JournalEntry> {
    const intent = (await this.entries()).findLast((entry) => entry.key === key && entry.phase === "intent");
    return this.append({ key, kind: intent?.kind ?? "unknown", phase: "done" }, data);
  }

  /** Intents whose most recent journal entry is still the intent (no done after it), in journal order. */
  async pendingIntents(): Promise<JournalEntry[]> {
    const latest = new Map<string, JournalEntry>();
    for (const entry of await this.entries()) {
      latest.delete(entry.key);
      latest.set(entry.key, entry);
    }
    return [...latest.values()].filter((entry) => entry.phase === "intent");
  }

  async isDone(key: string): Promise<boolean> {
    return (await this.entries()).some((entry) => entry.key === key && entry.phase === "done");
  }

  private async append(
    head: Omit<JournalEntry, "ts" | "data">,
    data: Record<string, unknown> | undefined,
  ): Promise<JournalEntry> {
    const entry: JournalEntry = { ...head, ts: this.now().toISOString() };
    if (data !== undefined) entry.data = data;
    await appendLineDurable(this.path, JSON.stringify(entry));
    return entry;
  }
}
