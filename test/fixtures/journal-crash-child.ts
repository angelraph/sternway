// Crash fixture: finishes one side effect, records the intent of a second, then hangs until killed.
import { Journal } from "../../src/durability/journal.js";

const [stateRoot] = process.argv.slice(2);
if (stateRoot === undefined) throw new Error("usage: journal-crash-child <stateRoot>");

const journal = new Journal(stateRoot);
await journal.recordIntent("push:sw-1-5.x", "git.push", { branch: "sternway/sw-1-5.x" });
await journal.recordDone("push:sw-1-5.x", { sha: "abc123" });
await journal.recordIntent("pr:sw-1-5.x", "gh.pr.create", { head: "sternway/sw-1-5.x" });
process.stdout.write("INTENT_RECORDED\n");
setInterval(() => undefined, 1_000);
