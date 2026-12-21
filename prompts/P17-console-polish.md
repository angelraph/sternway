Polish the Night Console into a product people enjoy opening every morning. Build it in two parts, in two sessions. When this prompt is given with "Part A" build only Part A; with "Part B" build only Part B.

Read docs/DESIGN.md first. Its hard bans still hold: no gradients, glows, glassmorphism, emoji, sparkles, stock illustrations or fake numbers, and one accent colour (brass) apart from the state colours. Every figure on every page comes from the committed data (runs/, the audit, bench/, tracebench/). When the console is showing fixture data, the sample-data banner stays.

## What we learned from three products (use these patterns, in Sternway's own look)

Linear (linear.app):
- A left-aligned hero: a short two-line statement, two buttons (one filled, one quiet), then the real product itself as the hero picture, inside a framed window. No illustration.
- A small monospace uppercase proof line under the hero, built from real counts.
- A numbered flow (01 to 04) that explains the product in four steps, each step linking deeper.
- A compact top navigation on public pages; a calm, dense sidebar inside the app; Ctrl+K reaches everything.

Vercel (the dashboard and the Geist system):
- Skeleton placeholders the exact shape of the content while anything loads, never a spinner on a blank page.
- Status dots and small chips with monospace SHAs and PR numbers.
- A search box with a visible key hint.
- Colour as roles: a 10-step grey scale mapped to background, hover, active, border, secondary text and primary text. Draw each border once; shadows are translucent, never grey halos.

Sentry (Releases):
- A release table where each row is one version or line, with health figures and the people involved, and every row links to its detail page.
- Status changes are explicit and dated, and a regression is shown as a regression, not hidden.

## Part A: the shell, the pages, speed and mobile

Fix these two first. They are real findings on main:
- **SonarQube S6845, twice:** "`tabIndex` should only be declared on interactive elements", in console/src/Fix.tsx line 98 and console/src/Timeline.tsx line 129. If the element is a scrollable region, give it a proper landmark role (`role="region"` with an `aria-label`) and drop the `tabIndex`; if the user acts on it, make it a real button or link. Keep keyboard access.
- **Lighthouse performance 0.81 on index.html** (needs 0.95). The whole console ships as one 342 kB script (111 kB gzip) and loads it before first paint. The landing page's first load must stay under 70 kB of gzipped JavaScript:
  - split the routes;
  - load the committed data as a separate JSON file after first paint (not bundled into the script);
  - self-host and preload the fonts;
  - keep nothing render-blocking;
  - avoid layout shift (set image and chart sizes, reserve skeleton space).

  Print the gzipped size of each chunk after `npm run console:build`.

1. Two layouts in one app.
   - Public pages use a top navigation (logo, How it works, Trust, Verify, Docs, FAQ, Changelog, and a filled "Open console" button) and a footer with every link, the repository, the licence and "Built with Tirion, runs on Omega, gated by SonarQube".
   - Console pages (Morning, Nights, Fix, Lines, Backport debt, Bench, Advisories) keep the sidebar.
   - Ctrl+K reaches every page in both layouts.
2. New independent pages. Each has its own route and its own file, and none of them is packed into the landing page:
   - `#/how`: How it works. The nine crew members as a numbered hand-off (Harbormaster to Purser), what each one proves, the two Omega workflows, where Tirion is called and where SonarQube decides. It uses a simple diagram drawn with HTML and CSS, not an image.
   - `#/trust`: the trust rules from docs/TRUST.md. Each rule shows the code that enforces it and the test that proves it, linking to GitHub.
   - `#/verify`: the six checks of `sternway verify`, the one command to run them, and the result for the latest committed night when one exists.
   - `#/faq`: a clean FAQ with questions grouped by topic. Each answer is an accessible disclosure (button with aria-expanded) and each question has a deep link (`#/faq?q=<id>`). Write the questions people will really ask: what it needs to run, whether it ever merges, what happens on a conflict, what "unknown" means, how it handles a crash, what it costs, which projects it suits, how to try it on your own repo.
   - `#/docs`: quickstart, configuration (`.sternway.yml` fields), the CLI commands with their exit codes, and the environment variables. Generate the CLI part from src/cli-help.ts at build time so it never drifts.
   - `#/changelog`: the build log. One entry per build prompt (P1 to P17) with its date, its commit and one plain sentence. Generate it at build time from git log and prompts/.
   - `#/nights`: every committed night, newest first, with its duration, crashes and resumes, PRs drafted and gate results, each linking to its night page.
   - `#/advisories`: every OSV advisory draft, with its affected ranges per line and a link to the JSON.
   - A real "not found" page with links back.
3. Speed. Opening any page must feel instant.
   - Load each route with React.lazy and preload its chunk when its link is hovered, focused or visible in the viewport.
   - Load the data once and share it.
   - Self-host Geist Sans and Geist Mono with font-display swap, and preload the two files used above the fold.
   - Use skeletons in the exact shape of the content, never a spinner on a blank page.
   - Keep the landing chunk small. Add or keep a Lighthouse job in .github/workflows/pages.yml with every category at 0.95 or more, on both the landing page and the Morning page.
4. Mobile first, down to 360 px wide.
   - Below 768 px the sidebar becomes a drawer opened from a header button. The drawer traps focus and closes on Escape and on navigation.
   - The top navigation becomes a menu sheet.
   - The exposure matrix becomes one card per fix, with a chip per line.
   - Wide tables scroll inside their own box with the first column sticky.
   - Touch targets are at least 44 px. No page scrolls sideways at 360 px.
5. Motion, restrained.
   - Route changes fade in with a 6 px rise over 180 ms (ease out).
   - Hover states take 120 ms.
   - Nothing loops forever except the live indicator on the landing page.
   - Everything respects prefers-reduced-motion.
6. Colour roles. Move the tokens to a role scale in the spirit of Geist (background 1 and 2, hover, active, border default, hover and active, secondary text, primary text) for both themes. Keep the existing hex values where they already serve a role.
7. Tests:
   - every new page renders its real content from fixture data;
   - the FAQ disclosure and its deep links work;
   - lazy routes load, and preload happens on hover;
   - the drawer opens, traps focus and closes;
   - the matrix switches to cards under 768 px (mock matchMedia);
   - reduced motion turns animation off.

## Part B: the landing page

The landing page (`#/`) is the front door. Its first screen is the product working, not a slogan. In order:

1. A one-line announcement bar linking to the latest night ("Night of <date>: <n> fixes traced, <n> lines proven. Read the morning report").
2. The hero, left-aligned:
   - **Statement:** "Every fix reaches every release line that needs it. By morning, with proof."
   - **Sub-line:** one sentence on how it works.
   - **Buttons:** "Open the console" (filled, to `#/morning`) and "How it works" (quiet, to `#/how`).
3. The live product as the hero picture, in a framed window: the real exposure matrix of the latest night.
   - On load, cells resolve in the order the night's events happened, with a brief 240 ms per cell and the whole thing done in under 2.5 s.
   - A small live dot and the night's date sit in the window's title bar.
   - Hovering a cell shows its evidence line.
4. A monospace uppercase proof line built from real totals across committed nights: fixes traced, lines proven, backports drafted, hours unattended, SonarQube gates passed.
5. "Last night, as it happened": the final 8 events of the latest night's log, appearing one by one, each with its time, its agent and a plain sentence, linking to the night timeline.
6. The numbered flow, 01 to 04:
   - **Trace:** find the commit that introduced the bug.
   - **Prove:** run the fix's test on every line.
   - **Backport:** Tirion writes the change.
   - **Gate:** SonarQube on the target line.

   Each step links to its part of `#/how`.
7. "Check it yourself": a copyable terminal block with `npx github:angelraph/sternway verify`, and the six checks as a compact list linking to `#/verify`.
8. The backport debt headline from the audit when one exists: how many fixes reached main but never reached an older line, linking to `#/debt`.
9. A closing row: "Built with Tirion, runs on Omega, gated by SonarQube", the repository link and the FAQ link.

Tests:
- the hero matrix uses the latest night's real data;
- the proof line totals match the data;
- the event list shows the final 8 events in order;
- every link goes to the right route;
- with reduced motion everything appears at once.

Also in Part B. These are the findings from scoring Part A locally with Lighthouse, using gzip like the CI server does:
- The page has no favicon, so the browser asks for `/favicon.ico` and gets a 404. That console error costs best practices points (96). Add a small inline SVG favicon in `console/index.html`: the brass mark on the ink background.
- Morning scores 92 on performance; it needs 0.95. LCP is 2.9 s and there are 62 KiB of unused JavaScript. Keep the entry chunk to what the first screen of each route needs. Render the Morning hero text before the matrix data arrives. Do not preload chunks a route does not use.
- The landing page scores 95, and its first load is 69.7 kB against the 70 kB budget. The new landing sections must not push it over. Load everything below the hero after first paint.

## For both parts

- Write all visible text in plain, short sentences. No em dashes, no en dashes, no `---` lines, no marketing words.
- Keep the existing tests passing.
- Run npm run console:build and confirm the site builds.
- Run npm run lint, npm run typecheck and the full suite with GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 npx vitest run, and fix every failure.
- Do not git commit or push.
- Keep SonarQube checks passing: no binaries by bare name through PATH (S4036), no sort without a compare function (S2871), no regexes with ambiguous repetition (S5852), no duplicated blocks, no nested template literals. Only erasable TypeScript.
