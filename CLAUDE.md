# CLAUDE.md

This file guides coding agents and people working in this repository. `AGENTS.md` is a symlink to it.

## What this is

Liminal space is a personal research feed for one reader, served at ivan.wiryadi.com/liminal-space/. Each morning
a Claude Agent SDK session, the scout, finds papers, news and reports and appends them to `site/digests.js` through
the scripts in `scripts/`. Its instructions are `scripts/scout/scout.md`, not this file. An entry's
metadata is copied from, or checked against, the publisher's page or Crossref's record. A Cloudflare Worker stores the entries in D1,
and a static page draws them. The owner's copy of the page, behind Cloudflare Access, also saves read marks, tags,
likes, comments, highlights and takeaways through the Worker.

```
GitHub Actions: scout.yml (daily), add.yml (connector requests)
  scripts/scout/scout.ts ─► scripts/scout/arxiv/arxiv.ts, proceedings.ts, digests.ts, … ─► site/digests.js
  scripts/deploy/sync.ts push ─► Worker /liminal-space/api/sync/push ─► D1
  scripts/deploy/build-site.ts ─► dist/liminal-space/ (page, the owner's copy, data/index.json + data/newest.json
                                                  (the newest 3 days) + data/months/*.json
                                                  + data/selected.json, the owner's marked papers with their public notes)
Browser: site/app.ts + site/page/*.ts
  public page ─GET data/*.json (the index, the months, selected.json)
  owner page ─GET/POST the owner API ─► Worker ─► D1
Worker crons ─► GitHub workflow_dispatch (scout.yml 22:00 and 23:00 UTC, add.yml every 15 min)
claude.ai connector ─► Worker /liminal-space/mcp (search, get_digest, add requests that add.yml carries out)
```

The daily run, in the order `scout.yml` runs it:

1. `sync.ts count` stops the run when today already has its ten topic papers.
2. `sync.ts pull` copies D1 into `site/digests.js`, and the step before it restores `.cache/`.
3. `newsfeed.ts` reads `feeds.json`, `digests.ts add` appends its items and `describe.ts` copies the descriptions of
   items that came without one, while `search.ts` fills the candidate pool.
4. `score.ts` scores the pool.
5. The owner's read marks and `feedback.json` are removed, then `scout.ts` runs the scout, which adds papers and items
   through `arxiv.ts`, `proceedings.ts`, `paper.ts`, `surprise.ts` and `digests.ts`, and enriches them with
   `first-page.ts`, `figure.ts`, `describe.ts` and `fulltext.ts`. Steps 1-5 are the job `scout`, which holds no secret
   after the session. It packs `site/digests.js`, `site/study.jsonl`, their pulled copies, `.cache/` and
   `.scout-logs/` (regular files only) into one tar file, encrypts it for a key only `publish` holds, and uploads it as an
   artifact.
6. The job `publish` runs on a fresh checkout and is the only one of the day's run that holds the Semantic Scholar and
   study secrets. The only jobs that hold the sync secrets are `publish`, `older` (Mondays) and `backfill` (a run
   started by hand with `since`). `publish` decrypts the tar file, unpacks it into a temporary folder, refuses it if it
   holds anything but files and folders, and copies only those paths into place. `study.ts` studies the day's Chinese entries and `camera-ready.ts`
   links each of today's papers, venue or not, to its published version in the proceedings files of `interests.md`
   (a match needs the normalised title and the first author's surname). `versions.ts` adds the published PDF and the
   preprint of today's papers, newest first, and stops starting papers after 30 minutes. `abstracts.ts` then adds an
   abstract to the DOI papers of the last 7 days that lack one, from the publisher's page, else the arXiv preprint, else
   Semantic Scholar. `topics.ts` adds OpenAlex's topics and keywords to the papers of the last 30 days. Then
   `sync.ts push` sends the new lines to D1, `push-study` the studies, `.cache/` is saved (after a session that
   succeeded), `sync.ts log` sends the scout's log, and the artifact is deleted, since anyone signed in to GitHub can
   download a public repository's artifacts. `add.yml` runs `versions.ts`, `abstracts.ts` and `topics.ts` on the papers
   a connector request added, before its push.
7. After a push was tried, the job `deploy` calls `deploy.yml`, which applies the D1 migrations (before the pull, so a
   table a migration adds can be read at once), runs `sync.ts pull` and `build-site.ts`, and deploys the page. The pull
   also writes the marked papers (`digests.standouts.json`, beside `digests.js`), which the build publishes with their
   notes as `data/selected.json`; marks and notes reach the public page with the next deploy.
8. On Mondays, the job `older` then looks up every older paper: `sync.ts pull` reads the site's public files,
   `camera-ready.ts --all` checks every paper with a venue and no published version, `versions.ts --all` every paper
   that lacks a version (30 minutes at most), `topics.ts --all` every paper without topics, and `sync.ts push` sends
   what they found. It runs on a fresh checkout with the sync secrets alone, and saves `.cache/` again after a session
   that succeeded. If it pushed, `redeploy` calls `deploy.yml` once more. A failed `older` job leaves the run green and
   says so in the job summary; the day's papers are already published.

## Commands

Node 26 and pnpm 12 (`packageManager` in package.json).

```bash
pnpm install --frozen-lockfile
pnpm run build                    # bundle site/app.ts, site/sw.ts and site/page/ into site/app.js, sw.js, claude-markdown.js and
                                  # study-strokes.js (Hanzi Writer, fetched on the first tooltip), and site/styles.css with site/style/ into site/style.css
pnpm run build:site               # build plus dist/ from site/digests.js
pnpm run preview                  # build:site, then wrangler dev on port 8787
pnpm run typecheck                # tsc on the root, site, service worker, tests and worker projects
pnpm exec biome check --write <files>
pnpm run test:unit                # Vitest, tests/unit/
pnpm exec vitest run tests/unit/app.test.ts -t "<test name>"
pnpm exec playwright install webkit  # once: the browser the phone scenarios (@phone) run in
pnpm run test:e2e                 # build, bddgen, then Playwright runs features/*.feature: @phone in headless WebKit
                                  # on a phone's screen (project phone), the rest in headless Chrome (project chrome)
pnpm exec bddgen && pnpm exec playwright test --grep "<scenario name>"
```

- Chrome and WebKit won't start inside the Bash sandbox (they need their own profile and Mach ports): run the e2e
  commands with the sandbox off. Chrome's own sandbox stays on (`chromiumSandbox: true` in `playwright.config.ts`).

- `site/digests.js` is gitignored, so a new worktree has none. Symlink the main checkout's copy into the worktree's
  `site/` before building or previewing there.

## Architecture

- `scripts/`: Node TypeScript CLIs, run directly with `node` (no build step), grouped by purpose. A program is a file
  with an `if (import.meta.main)` block; the modules beside it serve that group.
  - `scout/`: the daily run. `scout.ts` runs the session with its instructions `scout.md`; `search.ts` fills the
    candidate pool (the plan's pieces in `plan/`), `score.ts` scores it and `surprise.ts` lists the surprise paper's
    candidates. One folder per source: `arxiv/` (`arxiv.ts` appends papers, `figure.ts` and `first-page.ts` read their
    HTML), `proceedings/`, `openalex/` (`topics.ts` adds a paper's OpenAlex topics and keywords), `newsfeed/`, `news/`
    (Google News), `hugging-face/`, and `web/` (`describe.ts` copies a
    publisher's description, `paper.ts` appends a paper without an arXiv id once Crossref's record (with a DOI) or
    its page (without) agrees with its metadata, `fulltext.ts` downloads an item with `curl`, after checking each
    address, and turns it into text).
  - `digests/`: `digests.ts` answers questions about the digests file, adds items to it and checks every line.
  - `deploy/`: building the site (`build-site.ts`), syncing with D1 (`sync.ts`, with one module per job in `sync/`)
    and the connector's add requests (`add-requests.ts`).
  - `lib/`: what every group shares: the CLI exit and paths (`cli.ts`), one HTTP helper (`http.ts`) and its public
    address check (`public-address.ts`), the run date, the owner's feedback, HTML reading and `constants.json`.
  No program imports another program, `lib/` imports only `lib/` and `shared/`, only `scout/` imports from `scout/`,
  and only `cli.ts` in `lib/` calls `process.exit`; `tests/unit/layout.test.ts` checks all four. Outside `scripts/`,
  only tests import from it.
- `shared/`: the files the scripts, the Worker and the page all import, which import nothing from `scripts/`,
  `site/` or `worker/` (`tests/unit/layout.test.ts` checks it): `narrow.ts`, `entry-checks.ts` (what an entry may
  hold), `problems.ts` (collects failed checks as messages), `digest-lines.ts` (reads the lines of `site/digests.js`), `text.ts` (checks and helpers for URLs, text and
  days), `clean-text.ts` (turns a source's entities and markup into plain text as an entry is appended),
  `openalex.ts` (a paper's OpenAlex topics and what a stored one may hold), `entry-groups.ts`,
  `entry-markdown.ts`, `arxiv-id.ts`, `local-address.ts`, `site-data-shape.ts`
  and the Worker request shapes and limits in `owner-protocol.ts`, `push-protocol.ts`, `log-protocol.ts`,
  `connector-protocol.ts` and `notify-protocol.ts`.
- `site/`: the page. `index.html`, `app.ts`, which esbuild bundles with the modules in `site/page/` (the comment
  board's pieces in `site/page/comments/`, the search's in `site/page/search/`) into `app.js`, and the stylesheet: `styles.css` imports one file per part
  of the page from `site/style/`, and the build bundles them into `style.css`, which is build output like `app.js`.
  `sw.ts` is the owner's service worker, built into `sw.js`. The same page serves the public copy and
  the owner's copy; it knows which from its address. `site/katex/` is vendored KaTeX for TeX in
  titles and abstracts. On a mouse, `site/page/study.ts` opens a tooltip for the word under the pointer in a Chinese
  entry's title or description, from the words file the index names; it changes none of the entry's text. The page has the views Selected (the papers the owner
  selected, by main OpenAlex topic, each with its public note), Papers (the days' papers, each day ending with a line that links to its news, `site/page/day-news.ts`), News (the days' news items, articles and reports) and, on the owner's copy
  only, Logs (the scout's runs, read when Logs first shows). `site/page/selected.ts` names them and says which opens
  first (the public page on Selected, the owner's on Papers, `#feed` and `#papers` Papers, `#news` News, `#selected` either, `#logs` on the owner's;
  a link to an entry opens the view holding it); Papers and News draw the same days, filtered by kind;
  `views.ts` shows one, `selected-page.ts` loads Selected and `selected-view.ts` draws it, `scout-logs.ts` draws Logs
  and `standout-board.ts` saves the owner's marks and notes. Selected draws without waiting for the feed: the public
  one reads `data/selected.json`; the owner's gets the marked papers from the owner API and draws them by their saved
  marks.
- `worker/src/`: the Cloudflare Worker (`wrangler.jsonc`): sync, owner, connector (MCP) and log routes, Access
  checks, and the crons that dispatch GitHub workflows. `index.ts` holds the route table (`ROUTES`), which
  `routes.ts` dispatches through the path, method, token and same-site checks in that order; each route's handler
  sits in its module (`owner/` for the owner's checks, writes, reads and handlers; `mcp/` for the connector's
  messages and tools). `worker/migrations/` holds the D1 schema.
- `tests/unit/` holds the Vitest tests, `tests/support/` the Worker harness some of them share, `tests/fixtures/`
  the stand-in pages and files. The page's DOM tests run under jsdom (`// @vitest-environment jsdom`); jsdom lays
  nothing out, so sizes, scrolling and text selection are left to the scenarios in Chrome.
- `features/` holds the owner's reviewed scenarios, which playwright-bdd runs (`playwright.config.ts`) with the steps
  in `tests/steps/`, grouped by concept. `tests/steps/world.ts` gives each scenario the built page served by the real
  Worker with its own D1 (`tests/support/cloud.ts`), the digests pushed to it, and stand-ins for Access, Anthropic's
  API and arXiv. `tests/support/global-setup.ts` bundles the Worker and migrates a database once per run; Chrome
  reaches the Worker through a route at the site's own address. Every scenario
  fails on any console error a page logged, a Content-Security-Policy violation included.

Rules that hold across folders:

- `site/digests.js` changes only through the scripts. Each line is `digest(<JSON>);`, read by
  `shared/digest-lines.ts`, and its entries are checked by `shared/entry-checks.ts`; the Worker runs the same checks.
- "Today" is the date in Asia/Jakarta, in the scripts (`scripts/lib/run-date.ts`) and on the page (`site/page/days.ts`).
- A push never changes or removes a field a stored entry has: `worker/src/push.ts` adds a new entry, or adds the
  fields a stored entry of the same type lacks, if the result passes the checks and is at most 256 KB. The sync token
  can also store or replace a study (`study.ts`), set an add request's status and result (`requests.ts`), and store or
  replace a run's log (`logs.ts`).
- `WORKER_PATHS` in `worker/src/index.ts` must equal `assets.run_worker_first` in `wrangler.jsonc`;
  `tests/unit/worker-routes.test.ts` checks it.
- Every Worker route checks the Access token itself. Owner POSTs also need the owner's email, the site's Origin and
  the header `X-Liminal: 1`, which `site/page/owner.ts` sends.
- Workflows the Worker dispatches always run on `main` (`worker/src/schedule.ts`).

## Phone and desktop

The page targets the latest Chromium on a desktop, so Chromium-only features are fine there, and Apple's WebKit on a
phone, so the phone layout must work in the latest Safari engine.

The page has a second layout for a phone: a touch screen narrower than 600px, `PHONE_QUERY` in `site/page/phone.ts`
and the same media query in `site/style/phone.css`. It has a sticky bar with the last 7 days and Contents, each
entry's buttons in a row, a swipe left that marks an entry read, and comments in a sheet from the bottom (the side
panel's own dialog with the `comment-panel--sheet` class, set in `site/page/sheet.ts`). Every phone rule and
gesture sits behind that query, so a window with a mouse keeps the desktop page; keep it that way when changing
either. The Selected / Papers / News (/ Logs) menu sits in the header's flow and scrolls away with it: two columns with keycaps from 600px, one
line without keycaps below. The heatmap always counts papers; Selected hides it, and Selected and Logs hide the bar with the last 7 days and Contents,
which belong to Papers and News. On any touch screen, Highlight and Comment sit
in a bar at the bottom. The page runs under the iPhone's status
bar and home indicator (`viewport-fit=cover`); phone rules keep clear of them with `env(safe-area-inset-*)`, which is
0 on a desktop.

## Tests and commits

- A scenario describes something the owner asked for, in the words they would use to ask for it, checked from the
  outside, at any layer. Only scenarios the owner approved are added. Edge cases, error paths, limits, formats and
  security checks are unit tests. Scenarios live in `features/<name>.feature` and hold behaviour only.
- Commits follow Conventional Commits. Approved scenarios, step stubs and test names go in `test(...)` commits. No
  commit carries `[skip ci]`.
- Gherkin and Playwright are for end-to-end journeys only; everything else is a Vitest unit test.
- A comment is one short intent line saying what the block does, 5 words at most. Skip it when the code explains
  itself: would a junior engineer be confused without it? No decision-log comments (why, when, what was tried).
- pre-commit runs Biome, shellcheck and gitleaks on each commit, and one `typecheck` hook (`pnpm run typecheck`: the
  root, site, service worker, tests and Worker projects) whenever a TypeScript, tsconfig or package.json file changes.
- Tests run locally: while building, the ones a change adds or touches; before a merge into `develop`, the unit tests
  (`pnpm run test:unit`) and every scenario (`pnpm run test:e2e`, sandbox off), unless the owner says to skip a run.
- On GitHub, a pull request into `develop` or `main` runs the type check, Biome, the unit tests and the scenarios
  (`checks.yml`); pull requests into a feature branch run none. Nothing merges into `develop` or `main` before all of
  them pass.

## Branches and releases

`develop` is staging and `main` is production. Work reaches `develop` only through pull requests, and every push to
`develop` deploys staging. Production changes only through the pull request
from `develop` into `main`. Its description follows `.github/PULL_REQUEST_TEMPLATE/release.md`.
Before Claude opens or edits any pull request, `agy` (Gemini 4 Hydrogen Medium) rewrites the description from the draft
alone, and Claude accepts or rejects each change; if `agy` fails, the rewrite is skipped.
Staging reads production's entries from its public files, and builds its Selected data from the papers marked in
staging's own database (`sync.ts standouts --database`), so the owner's marks there stay on staging. `staging.yml` also
runs by hand (`workflow_dispatch`), to publish a mark made on staging without a push to `develop`.

- Claude merges into `develop`, as `claude-ivn`, once the local tests and GitHub's checks pass. The owner then tries
  the change on staging, and decides between more fixes and a release. Never hand the owner local test commands.
- Once the staging deploy for a merge finishes, end the report with a clickable link to the staging page that shows
  the change (the staging address is in `CLAUDE.local.md`): the owner's copy for anything only the owner sees, else
  the public page, with the view's hash (`#papers`, `#news`, `#selected`, `#logs`) where one applies. Under the link,
  list what to check: one line per change, saying where to look and what should happen.
- A merge into `main` needs the owner's explicit approval, each time. Never commit or push to `main`, and open the
  release pull request only when the owner asks for it.
- Every merge is a merge commit, never a squash.

Open and merge pull requests with `gh stack` (`gh stack merge <n> --merge -y`). Stacked PRs are enabled on this
repository and have worked all along. When `gh stack` says "Stacked PRs are not enabled", the Bash sandbox is
blocking its check, not GitHub: run every `gh stack` command with the sandbox off. Never fall back to plain `gh pr create` because of that message.
