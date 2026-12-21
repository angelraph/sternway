P17 Part B, speed fix. Part B is already built in this working tree. Read console/src/tween.ts, Landing.tsx, LandingMore.tsx and Morning.tsx first. On Windows run the suite with npx vitest run.

I scored your Part B build with Lighthouse 12 (simulated mobile throttling, gzip, like the CI job). It got worse than Part A:
- landing #/: performance 69, total blocking time 1,600 ms, main thread work 3.7 s (Part A: 95, TBT 150 ms)
- #/morning: performance 73, TBT 870 ms, main thread work 2.9 s
CI needs 0.95 on both. The likely cause is animation through React state:
1. tween.ts calls a React state setter on every requestAnimationFrame, so the whole screen re-renders about 60 times a second while figures count up. Write the number into the DOM through a ref (element.textContent) instead, with no React re-render. Start it only after first paint and stop it when done.
2. LandingMore.tsx uses setInterval to resolve matrix cells, re-rendering the matrix each tick. Render every cell once in its final state and reveal it with CSS only: an animation with animation-delay of index * 240ms. Under reduced motion, no animation.
3. Check for anything else that re-renders on a timer or on scroll, and remove it from the first 5 seconds after load.
Keep every test passing: update the tests that mocked tween to check the final text, and check the CSS delays. Then run lint, typecheck, console:build and the full suite (GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run) until all pass. Do not commit or push.

## Round 2: the Morning page

After round 1 the landing page scores 92 (TBT 170 ms), but `#/morning` still scores 69 to 83 (TBT 390 to 1,270 ms). The Lighthouse profile of `#/morning` with the sample data:
- One long task of about 900 ms (simulated) that Lighthouse cannot attribute to a script, starting about 1 s after load. Main thread "Other" is 1.7 s.
- The entry chunk `index-*.js` spends 460 ms in script evaluation, with long tasks of 177 ms and 114 ms at about 2 s.
- LCP is 3.2 s; the LCP element is in the Morning page.

What to do:
1. Render Morning in two phases. First paint: the hero and the figures. Then the matrix, the incidents and the decision, inside `startTransition` or after the browser is idle, so no single task runs over 50 ms.
2. Check `sample.ts` and the data loading for heavy work at import time or on the first render, such as building or sorting large arrays, parsing a big JSON or computing the whole timeline. Do that work lazily, or once at build time in `scripts/console-data.ts`.
3. Move any code only Morning needs out of the entry chunk.
4. In `console/lighthouserc.json`, set `numberOfRuns` to 3 and assert on the median run (`"aggregationMethod": "median-run"` on each category assertion), the standard way to cut run-to-run noise. Keep `minScore` at 0.95.
Keep every test passing, the landing first load under 70 kB, and the same checks as before. Do not commit or push.

## Round 3: paint the hero text before the script

After round 2: `#/morning` scores 92 (TBT 60 ms) and `#/` scores 93 (TBT 130 ms). Both now lose only on LCP: 3.1 s on Morning and 2.8 s on the landing, with FCP at 1.8 s. The LCP element is hero text that React renders only after the 69 kB entry chunk has downloaded and run. Meanwhile `index.html` preloads two variable fonts of about 70 kB each, and they compete with that chunk for bandwidth on the throttled network.

1. Put static HTML for the hero of the landing page and of Morning inside `#root` in `console/index.html`: the same heading text, classes and layout as the React version, so it paints at first paint. A tiny inline script before it picks which hero to show from `location.hash`, and shows neither on other routes. React replaces it on mount with the same text in the same place, so there is no layout shift (CLS stays 0).
2. Preload only Geist Sans. Load Geist Mono without a preload, with `font-display: swap`. Check that the hero uses only Geist Sans.
3. Add a test that index.html carries both static heroes, and that the inline script picks the right one for `#/`, `#/morning` and another route.
Keep everything else as it is: the landing first load under 70 kB, CLS 0, lint, typecheck, console:build and the console tests. Do not commit or push.
