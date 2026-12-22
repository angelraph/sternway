// One short sentence for each refusal code, so every screen that says why a cell was refused says it the same way.
// Kept out of report.tsx, which the landing page ships in the first chunk.

export const refusalReasons: Record<string, string> = {
  EXPOSURE_UNKNOWN: "the fix's test gave no clear answer on this line",
  FEATURE_ABSENT: "the line does not have the code the fix changes",
  SECURITY_SENSITIVE: "the fix touches a security-sensitive path",
  GATE_FAILED_TWICE: "the fix's tests or the SonarQube gate still failed after a retry",
  DIFF_OVER_BUDGET: "the change is larger than the diff budget allows",
  TIRION_TIMEOUT: "Tirion ran out of time",
  TIRION_FAILED: "Tirion did not produce a usable change",
  SUITE_BROKEN: "the full test suite fails on this line",
  NO_TEST_IN_FIX: "the fix has no test to run",
  PICK_EMPTY: "the fix's change is already on the line, but its test fails there",
  NO_CHANGE: "Tirion found the line already handles this and made no change; a person should confirm",
  WORKER_NOT_ADMITTED: "Tirion is not admitted as a code worker",
};

/** The reason for a code. A code with no sentence is still words, never the bare code. */
export const refusalReason = (code: string | undefined) =>
  (code && refusalReasons[code]) || (code ? code.toLowerCase().replaceAll("_", " ") : "no reason was logged");

/** Why a fix's origin could not be traced: what happened to its bisect. Each completes "N fixes ...". */
export const traceReasons: Record<string, string> = {
  NO_GOOD_TAG: "had no release tag where the test passes",
  TEST_NOT_RED_AT_PARENT: "had a test that does not fail before the fix",
  MAX_PROBES: "needed more probes than the limit allows",
  TOO_MANY_SKIPS: "had too many commits the test could not run on",
  ONLY_SKIPPED_LEFT: "had only commits the test could not run on left to try",
};
