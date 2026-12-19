# Sternway Night Console: design specification

The Night Console is Sternway's face: the page a maintainer opens with their coffee, and the page judges see at the end of the demo. It is a **static site generated from `runs/`**, published on GitHub Pages, with a link in every morning report.

It must look like a tool a serious infrastructure company shipped, not like an AI-generated landing page.

---

## 1. The three references, and what we take from each

| Reference | Why it fits Sternway | What we take | What we leave |
|---|---|---|---|
| **Sentry: Releases and Suspect Commits** | The same domain: releases, regressions, "which commit caused this, and who is likely responsible". Sentry made *release health* a first-class view. | The **release-line health** view: one row per line, adoption-style figures, gate status, "behind main" count. **Suspect-commit card** → our *Origin card* (commit, PR, author, version where it was introduced). Every number links through to its evidence. | Sentry's dense chart chrome and sidebar sprawl |
| **Linear: the 2024 UI redesign** | The benchmark for a calm, fast, high-density developer tool. Its redesign explicitly cut visual noise and improved alignment, hierarchy and density in the app's global frame. | A **calm frame**: one quiet sidebar, content-first, hairline separators instead of boxes. A **⌘K command menu** that jumps to any fix, line or night. Fast, short motion; keyboard-first (`j/k` to move, `enter` to open, `[` `]` to switch nights). | Linear's purple brand accents |
| **Vercel: the Geist design system** | Built for developers, with high-contrast accessible colours, and the **Geist Sans / Geist Mono** typefaces (SIL Open Font License, free to bundle). Vercel's deployment timeline and build-log views are the model for a night of steps. | **Typography**: Geist Sans for UI, Geist Mono for SHAs, versions, timestamps and log lines. **Status dots**, the relative-time card, the "middle-truncate" pattern for long SHAs and branch names. The **build-log look** for the night timeline. | Vercel's marketing gradients |

---

## 2. Visual language: "chart room"

Sternway is a ship's logbook for a codebase. The look is **instrument-grade**: precise, quiet, numerical. It is not nautical kitsch: no anchors, waves, ropes or compass art.

### Hard bans (a design review fails on any of these)
- No gradients, glows, glassmorphism, blurred blobs, noise textures or "aurora" backgrounds.
- No emoji in the UI, no sparkles or "AI" icons, no stock illustrations, no 3D, no mascot.
- No centred hero with a giant headline. The first screen is the data.
- No more than one accent colour on screen apart from the state colours.
- No lorem ipsum or fake numbers. Every figure comes from `runs/`.

### Colour (dark is the default theme; light is a true mirror, not an inverted afterthought)
| Token | Dark | Light | Use |
|---|---|---|---|
| `--ink-0` (background) | `#0B0D10` | `#FBFBFA` | page |
| `--ink-1` (surface) | `#111418` | `#FFFFFF` | panels |
| `--ink-2` (raised) | `#171B21` | `#F4F4F2` | hover, selected row |
| `--line` | `#232830` | `#E4E4E0` | 1px hairlines |
| `--fg-1` | `#ECEDEE` | `#111316` | primary text |
| `--fg-2` | `#9BA1A6` | `#5F6368` | secondary text |
| `--fg-3` | `#5E656D` | `#8E9196` | tertiary text, axis labels |
| `--signal` | `#E8C77A` | `#9A6B00` | **the single accent: brass.** Focus rings, the timeline playhead, active nav |

State colours (the only other colours allowed; each always comes with a glyph and a label, never colour alone):
| State | Colour (dark) | Glyph |
|---|---|---|
| affected | `#E5484D` | filled square ■ |
| backported (red→green) | `#30A46C` | half-filled square ◧ that fills on hover |
| not affected | `#5E656D` | outline square □ |
| refused | `#F5A524` | slashed square ⊘ |
| unknown | `--fg-3`, dashed 1px border | dotted square ⬚ |

Contrast: all text is at least WCAG AA; numbers in tables are AAA.

### Type
- **Geist Sans** 13px/20px for UI, 12px for table cells, 20px/28px for page titles. Only weights 400, 500 and 600.
- **Geist Mono** for every SHA, version, branch, timestamp, duration and cost. `font-variant-numeric: tabular-nums` everywhere numbers line up.
- Sentence case everywhere. No ALL-CAPS labels except 11px table headers with 0.04em tracking.

### Layout
- 4px base grid; spacing scale 4 / 8 / 12 / 16 / 24 / 32 / 48.
- Frame: a 232px sidebar (nights, lines, bench), and a content column up to 1200px.
- Borders are 1px hairlines; corner radius is 6px for panels, 4px for chips. No shadows in dark mode; one soft shadow (`0 1px 2px rgb(0 0 0 / 0.06)`) in light mode.
- Data density over decoration: a full night must fit on a 1440×900 screen without scrolling.

---

## 3. Screens

### 3.1 Morning (the default route `/`)
1. **Header line** (no hero): `Night of 21 Dec · 23:02 → 05:14 · 6h 12m unattended · 1 crash, resumed`, in Geist Mono with status dots.
2. **Summary strip:** four figures with small labels: *fixes checked*, *lines affected*, *draft PRs*, *needs you*. Each number counts up once on load (see Motion).
3. **Exposure matrix:** rows are fixes, columns are lines. Each cell is a state glyph plus a 1-word label. Hover shows a card with the evidence (test command, exit code, SHA). Click opens the Fix view.
4. **What went wrong:** a plain list with timestamps. This section is never hidden or collapsed.
5. **One decision for you:** one sentence and one button that links to the PR or issue.

### 3.2 Night timeline (`/night/:date`)
The Vercel build-log model, made spatial:
- A horizontal 6-hour axis. **One lane per agent** (Harbormaster, Tracer, Surveyor, Pilot, Wright, Assayer, Registrar, Herald, Purser). Steps are bars; side effects (push, PR) are diamonds.
- **The crash** is a full-height brass hairline labelled `process killed 03:12:07`, followed by `resumed 03:13:01 · step resolve · Tirion session ses_…`. The gap between is hatched.
- A **playhead** and a scrubber below: drag it, or press space, to **replay the night**. The log panel on the right streams the lines at that moment, in Geist Mono.
- Heartbeat passes are tiny ticks on a baseline, which proves "unattended for 6 hours" at a glance.

### 3.3 Fix (`/fix/:pr`)
- **Origin card** (the Sentry suspect-commit model): `introduced by #6911 · a1b2c3d · v5.1.0 · 11 probes`, author avatar, link.
- **Bisect strip**: the commit range drawn as a 1-pixel-per-commit strip. Each probe shades the half it rules out, in sequence, until one commit remains, outlined in brass. This is the signature visual of Sternway.
- **Per line**: exposure evidence, conflict class, Tirion run (duration, cost, session id), red→green proof, SonarQube gate for the target branch with its conditions, draft PR link.
- **OSV panel**: the JSON in a read-only code block with a copy button, plus the human summary.

### 3.4 Lines (`/lines`)
The Sentry release-health table: line · SonarQube gate (status dot + conditions on hover) · fixes behind main · open drafts · last night touched. Sparkline of "behind main" across nights.

### 3.5 Bench (`/bench`)
TraceBench and BackportBench tables. Every row is a case, failures included, sortable. Above each table, one figure and one sentence, e.g. `21 / 25 exposure agreement`.

---

## 4. Motion

Motion explains state changes. It never decorates.

| Moment | Motion | Timing |
|---|---|---|
| Page change | content cross-fades and rises 4px | 160ms, `cubic-bezier(0.2, 0, 0, 1)` |
| Summary numbers | count up once, from 0 | 600ms, ease-out, tabular numerals so nothing jitters |
| Matrix on load | cells resolve **in the order their events happened in the night**, from dotted outline to their state | 24ms stagger, 180ms each; whole matrix < 1.2s |
| Bisect strip | each probe shades the ruled-out half and the range tightens | 220ms per probe; plays once on view, replayable with a small ↻ |
| Crash marker | the brass line draws top to bottom once, then the hatched gap fades in | 400ms |
| Timeline replay | the playhead moves at 1 night-hour per 4 seconds; steps light as they start | linear |
| Hover cards | appear after 80ms, fade in 120ms, never move the layout | |

- Animate only `transform` and `opacity`, so everything stays at 60fps.
- `prefers-reduced-motion: reduce` turns off every animation; the final states render at once.
- No looping animation anywhere, except the playhead while the user is replaying.

---

## 5. Build

- **Stack:** Vite + React + TypeScript; CSS variables + CSS modules (no UI kit, no Tailwind theme defaults that look generic); the Motion library (`motion`) for the sequences; `@fontsource/geist-sans` and `@fontsource/geist-mono` (or the `geist` package) self-hosted.
- **Data:** `npm run console:build` reads `runs/**` and `bench/results/**` and writes `console/public/data/*.json`. The site is fully static, so there are no secrets and no server.
- **Deploy:** GitHub Pages via a GitHub Actions workflow on every push to `main` that changes `runs/`. The morning report links to `https://angelraph.github.io/sternway/#/night/<date>`.
- **Quality:** Lighthouse ≥ 95 in every category; full keyboard navigation; visible focus rings in `--signal`; vitest + Testing Library on the data transforms and components, so SonarQube new-code coverage stays ≥ 80%.
- **Review gate before the demo:** screenshots of all 5 screens at 1440×900, dark and light, checked against section 2's hard bans.
