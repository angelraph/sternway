import type { ConsoleData } from "../../scripts/console-data.js";

/** The night the console features: the newest full night, or the newest log when every log is a short run. */
export function featuredNight(nights: ConsoleData["nights"]) {
  return nights.find(night => !night.short) ?? nights[0];
}
