import { useEffect, useState } from "react";
import type { Site } from "../../scripts/console-data.js";

// site.json: the trust rules, the build log and the latest verify result, written at build time. Loaded once, on the
// first page that needs it, and shared.
let request: Promise<Site> | undefined;
let loaded: Site | undefined;

export function loadSite() {
  request ??= fetch("./data/site.json").then(async response => {
    if (!response.ok) throw new Error("Could not load site");
    loaded = await response.json() as Site;
    return loaded;
  });
  request.catch(() => { request = undefined; });
  return request;
}

/** Tests and the build can hand the data over directly. */
export function primeSite(site: Site | undefined) {
  loaded = site;
  request = site && Promise.resolve(site);
}

export function useSite() {
  const [state, setState] = useState<{ site?: Site | undefined; failed?: boolean }>(() => ({ site: loaded }));
  useEffect(() => {
    if (state.site) return;
    let live = true;
    loadSite().then(site => { if (live) setState({ site }); }, () => { if (live) setState({ failed: true }); });
    return () => { live = false; };
  }, [state.site]);
  return state;
}
