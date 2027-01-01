# Repository Guidelines

- Repo: `moo-family-bookshelf`
- Language: 繁體中文 for everything a person reads — UI strings, the main README, `docs/`, `CHANGELOG.md`, `site/`, PR and issue bodies, and ALL assistant/bot replies and reports (chat, PR, and issue comments). English for code identifiers, code comments, commit messages, branch names, and PR / issue titles. The full list and its two bilingual exceptions are in `.claude/rules/global.md` → Language. Agent-facing documents — this file and everything under `.claude/` — are English; the 繁中 that legitimately stays in them (strings the agent emits or matches verbatim) is defined in `.claude/rules/global.md` → Language → "The exemption".
- In chat replies, file references must be repo-root relative only (example: `extension/src/dialog/FamilyShelf.tsx:42`); never absolute paths.

## Project Overview

MooFamily Bookshelf is a Chrome Extension that injects a Dialog into the Readmoo (讀墨) web interface, allowing family account members to browse each other's shared books. All interactions happen via Dialog overlays — no new routes/pages are created.

Key design decisions:

- **Privacy first**: all books default to not-shared; users opt-in per book, or opt in once for future books with the 新書預設開放 setting (off by default; see Security & Privacy Rules → Default closed).
- **Personal settings persist across families**: sharing preferences are tied to the user, not the family group. Unbinding from a family does not reset settings.
- **Family is a prerequisite**: the Dialog shows an onboarding screen until the user creates or joins a family.
- **Child accounts excluded**: Readmoo child accounts cannot use the web interface, so they are out of scope.

## Project Structure

```
moo-family-bookshelf/
├── docs/                        # Project documentation (plans, architecture, privacy)
│   ├── project-plan.md
│   └── architecture.md
├── shared/                      # Cross-app TypeScript library (no build step)
│   ├── src/
│   │   ├── account/            # Email shape rule shared by the Extension scraper / cookie parser and the PWA login form
│   │   ├── api/                # Wire types (BoolFlag / envelope / family / personal-books / public-shelf / verify records) + endpoint URL validation + sync-code @host classification + backend data-field runtime coercion + member / bookshelf / personal-books / public-shelf / verify-method payload validation + issued-credential check (auth token / expiry) + the shared envelope reader + hex-id assertion + the already-deleted account error code + account-settings values and guards (auto-sync interval / floating-icon size) + the account-settings record, its response validation, the shared `accountSettings` requests and their copy + the `/api/version` fetch + the sharing of concurrent GETs (`inflightGets.ts`) + the book's series fields (all three or none) and the PUT-books size cap
│   │   ├── async/              # Serial write queue (one write at a time, minimum gap, optional timeout), used by the Extension's account-settings writes and all public-shelf writes
│   │   ├── borrow/             # Borrow wire types + borrow-list payload validation + borrow-request failure copy (error code → 繁中 string) + borrow-history cap and its UI hints + the borrowed-books request with its response validation + the 借閱中 / 借閱過 mark rules and labels + the member can-lend map + the borrow limits the Worker shares (`limits.ts`) + the batch-borrow reply validation and copy
│   │   ├── config/             # Readmoo host/selector config, report links
│   │   ├── crypto/             # deriveUserId / sha256Hex + sync code encode/decode
│   │   ├── familyShelf/        # Family-shelf sort, merging of duplicate books, series grouping + series-card covers, update tracking, pref refs + pref-sync controller + multi-select batch rules (`batchActions.ts`) + hidden / favorites count limits (`prefLimits.ts`)
│   │   ├── hostNote/           # SyncCodeHostNote copy (join / verify / onboarding lead-ins)
│   │   ├── icons/              # Inline brand SVG paths
│   │   ├── invite/             # Invite message templates
│   │   ├── personal/           # Personal-shelf save strategy (PUT vs PATCH) + full-PUT conflict rebase + series fields dropped from an over-cap PUT + save-error copy
│   │   ├── publicShelf/        # Public-shelf local-vs-server divergence rule + shelf-list rules (visible books / hidden picks / expiry / order / picks to save / server limit) + one shelf's unanswered edits and which failures certainly stored nothing + the edit hook's return type + the one queue all shelf writes go through + the access code (format, input tidying, copied text, header name)
│   │   ├── recovery/           # Forgot-secret hint copy (question / link label / self-hosted fallback)
│   │   ├── safeUrl/            # Readmoo cover / book URL render-time filters (return `String(url)`)
│   │   ├── storePage/          # Store-page chip index (build / parse / lookup) + chip copy (#313)
│   │   ├── unkick/             # Member-removal copy (remove confirm / un-kick notice / refused rejoin) + rejoin-wait hours
│   │   └── verifyInput/        # PIN / pattern secret-entry rules (lengths, min dots, digit strip, wire serialization) + mismatch / counter copy
│   ├── eslint.config.js
│   ├── tsconfig.json
│   └── package.json
├── extension/                   # Chrome Extension source
│   ├── src/
│   │   ├── dialog/              # Dialog UI (React) — injected into Readmoo pages
│   │   │   ├── Onboarding.tsx       # Gate screen: create/join family
│   │   │   ├── PersonalShelf.tsx    # Per-book share toggle
│   │   │   ├── FamilyShelf.tsx      # Aggregated family bookshelf
│   │   │   └── FamilySettings.tsx   # Sync code, members, leave family
│   │   ├── options/             # Extension options page (store-page chip switch; opened from the toolbar icon)
│   │   ├── secureFrame/         # Extension-origin iframe (secure-frame.html) hosting the secret-entry / credential screens; MessageChannel + nonce protocol
│   │   ├── content/             # Content Script (scrape book list + inject Dialog)
│   │   ├── background/         # Service Worker
│   │   └── api/                # API client (configurable endpoint)
│   ├── tests/
│   │   ├── unit/              # Unit tests (crypto, api, utils)
│   │   ├── component/        # Component tests (React Testing Library)
│   │   └── e2e/              # E2E tests (Playwright + Extension)
│   ├── public/
│   │   └── manifest.json       # Manifest V3
│   ├── vitest.config.ts
│   ├── playwright.config.ts
│   ├── vite.config.ts
│   └── package.json
├── worker/                      # Cloudflare Workers backend (self-hostable)
│   ├── src/
│   │   ├── index.ts
│   │   ├── durable/           # AttemptBudgetObject: the Durable Object counting the verification gate's hourly attempt budgets
│   │   └── backup/            # Separate Free-tier Cron Worker: daily KV → R2 backup (docs/kv-backup-plan.md)
│   ├── tests/
│   │   ├── unit/              # Unit tests (routes, middleware)
│   │   └── integration/      # Integration tests (Hono app + in-memory mock KV)
│   ├── vitest/                # Vitest-only stand-in for the `cloudflare:workers` runtime module (aliased in vitest.config.ts)
│   ├── vitest.config.ts
│   ├── wrangler.toml
│   ├── wrangler.backup.toml    # Backup Worker config template (copy to the gitignored wrangler.backup.local.toml)
│   └── DEPLOY.md               # Self-hosting guide + backup activation / restore drill
├── scripts/
│   ├── kv-backup/               # Archive format (shared with the backup Worker) + restore CLI modules
│   ├── kv-restore.mjs           # Restore a backup into an EMPTY isolated KV namespace (dry-run by default)
│   ├── kv-restore-drill.mjs     # `pnpm backup:drill`: monthly dry-run of the latest backup via the local wrangler login
│   ├── test-kv-backup-runtime.mjs # Local Miniflare drill of the real scheduled handler
│   └── test-attempt-budget-runtime.mjs # Local Miniflare drill of the real AttemptBudgetObject (parallel reserves, refund, reset)
├── pwa/                         # PWA mobile viewer (Phase 3)
├── site/                        # GitHub Pages landing page
│   └── index.html
├── .github/
│   └── workflows/
│       ├── cicd.yml            # CI (lint/typecheck/test/build) + CD (Worker/PWA/Pages deploy, Release)
│       ├── claude-code-review.yml # Automatic Claude review on every PR open / ready / reopen
│       └── claude.yml          # Manual @claude trigger: re-review and Q&A from a comment / issue
├── Dockerfile                   # Long-term reproducible dev environment (pinned Node image + pnpm); extension-dev / worker-dev / pwa-dev targets
├── docker-compose.yml           # `docker compose up`: Worker :8787, PWA :5173 (HTTPS), Extension build → extension/dist
├── AGENTS.md                    # This file
└── CLAUDE.md                    # → AGENTS.md
```

### The `shared/` package

`moo-family-bookshelf-shared` is a source-only TypeScript package inside the workspace with NO build step — `extension/`, `pwa/` and `worker/` all import the sources directly as `moo-family-bookshelf-shared/<entry>`; the first two bundle them with their own Vite config, `worker/` with wrangler's esbuild (all three map the package via `paths` → `../shared/src/*` in their `tsconfig.json`). It holds the logic that MUST behave identically on every surface — Readmoo config and the cover-URL whitelist, the render-time cover / book URL filters, the email → userId hash (`deriveUserId`), sync code encode/decode, invite messages, the personal-shelf save strategy, family-shelf sorting / update tracking / viewer-private preference sync, API endpoint validation and sync-code `@host` classification, API wire types (`BoolFlag` / the `{ data, error }` envelope / family and borrow records) and their boundary validation, the PIN / pattern input rules and copy — so that one rule is never written once per surface and left to drift apart.

- **No runtime-specific API may be relied on.** Besides the browser-side importers, `shared/` is imported by the Node scripts under `extension/scripts/` that run under `tsx`. `tsconfig.json` does include the `DOM` lib (needed for `URLSearchParams` typing), so `eslint.config.js` blocks `document` / `window` / `localStorage` / `sessionStorage` / `navigator` with `no-restricted-globals` — the boundary is guaranteed by static checking, not by convention.
- **CI coverage**: `shared/` has its own `lint` / `typecheck` scripts, run inside CI's `extension-check` job (`shared/**` is already in that job's path filter), so a new file is checked with no extra wiring. `worker-check`'s path filter covers `shared/**` too, so a change to `shared/` also runs the Worker checks and a broken import cannot pass silently.
- **Tests**: `shared/` has no test script of its own; its behaviour is covered by `extension/tests/`, `pwa/tests/` and `worker/tests/`.

## Tech Stack

| Layer    | Technology                | Notes                                                       |
| -------- | ------------------------- | ----------------------------------------------------------- |
| Frontend | React + TypeScript + Vite | Chrome Extension, Dialog injected via Content Script        |
| Mobile   | PWA                       | Shares the same Workers API; cannot scrape Readmoo          |
| Backend  | Cloudflare Workers        | Serverless; free tier sufficient; self-hostable             |
| Storage  | Cloudflare KV             | `user:{id}` for personal settings, `family:{id}` for groups |
| Storage  | Durable Objects (SQLite)  | Verification attempt budgets only (`ATTEMPT_BUDGET`)        |

## Build & Development Commands

- Runtime: Node 22+ (wrangler 4.132+ hard requirement)
- Install deps: `pnpm install`
- Dev (extension + PWA, local wrangler): `pnpm dev`
- Dev (extension + PWA, deployed dev worker): `pnpm dev:remote`
- Build (extension): `pnpm build`
- Build for dev worker (extension + PWA): `pnpm build:dev`
- Build (Firefox, test/dev): `pnpm build:firefox:dev` — compiles in dev mode then transforms to Firefox; load `extension/dist-firefox-direct/manifest.json` via `about:debugging`
- Type check: `pnpm typecheck`
- Lint/format: `pnpm lint` / `pnpm format` — lint runs ESLint with `--max-warnings 0`, so warnings fail CI, not just errors
- Tests (extension): `pnpm test`
- Tests (specific file, any package): `npx vitest run <path>` from inside `extension/`, `pwa/`, or `worker/` — `pnpm test -- <path>` does NOT filter in ANY package (the `--` is swallowed and the full suite runs)
- Tests (worker): `cd worker && pnpm test`
- Tests (e2e): `pnpm test:e2e`
- Worker dev: `cd worker && wrangler dev`
- Worker deploy: `cd worker && wrangler deploy`

## Testing

### Framework & Tools

| Tool                  | Scope              | Purpose                                                                         |
| --------------------- | ------------------ | ------------------------------------------------------------------------------- |
| Vitest                | Extension + Worker | Unit & integration tests                                                        |
| React Testing Library | Extension          | Component tests for Dialog UI                                                   |
| Playwright            | Extension          | E2E tests with Chrome Extension loaded                                          |
| `createMockKV()`      | Worker             | In-memory KV for unit & integration tests                                       |
| Miniflare             | Worker             | Local runtime behind `wrangler dev` (dev server, E2E) — not used by `pnpm test` |

### Test Structure

- Extension tests: `extension/tests/{unit,component,e2e}/`
- PWA tests: `pwa/tests/{unit,component,e2e}/`
- Worker tests: `worker/tests/{unit,integration}/`
- Tests colocated by type, not by source file.

### Conventions

- Run `pnpm test` before pushing; CI will gate on this.
- Coverage targets: `worker/src/` ≥ 90%; `extension/src/api/` and `pwa/src/api/` ≥ 80% (lines / statements); Extension and PWA overall ≥ 70%.
- Tests must clean up state (no leaked timers, mocks, or KV entries).
- Worker integration tests run the Hono app in-process against the in-memory `createMockKV()` (`worker/tests/helpers/mockKv.ts`) — never connect to real Cloudflare in CI. Details and the mock's limits: `.claude/rules/test.md`.
- E2E tests load the built Extension into a real Chrome instance via Playwright.

### Key Test Scenarios

- **Crypto**: deriveUserId hashing, sync code encode/decode (with/without `@host`).
- **Dialog state machine**: no family → onboarding, has family → main view, unbind → back to onboarding.
- **Personal shelf**: all books default to not-shared, toggle works, save-before-sync enforced.
- **Family lifecycle** (Worker): create → join → query → leave → query excludes former member.
- **Permission isolation** (Worker): non-member cannot access family bookshelf or modify others' settings.

## CI/CD

### CI (GitHub Actions)

Every push/PR triggers:

- `extension-check`: lint → typecheck → test → build. **It also owns `shared/`'s lint and typecheck** (`shared/**` is in this job's paths filter; hanging them off an existing job avoids touching `ci-success`'s `needs`, which would let the gate pass silently)
- `worker-check`: lint → typecheck → test → build
- `pwa-check`: lint → typecheck → test → build
- `e2e` (PR to `main` only): build extension + start a local `wrangler dev` Worker (Miniflare) + Playwright E2E
- `pwa-e2e` (PR to `main` only): PWA Playwright E2E
- `format`: `pnpm format:check` (Prettier) over the whole repo, on every push/PR with no path filter — docs and config files included, which no package filter covers. The local lint-staged hook alone is skippable with `--no-verify`
- `audit`: `pnpm audit --prod --audit-level=high`, on every push/PR with no path filter (a new advisory arrives without any file changing). Dev-only dependencies are excluded on purpose — wrangler / miniflare tooling carries high advisories that never ship to a user. It reads only the lockfile, so the job installs nothing
- `docker`: only when `Dockerfile`, `docker-compose.yml`, `.dockerignore`, any `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` or `cicd.yml` change (the `docker` path filter) — `docker compose build`, then an in-image `pnpm build` of the extension, PWA and Worker via `docker run` (never `docker compose run`, whose bind mounts would hide a dependency missing from the image). `worker-check` also runs on the `docker` filter, because `worker/tests/unit/nodeEngineFloor.test.ts` checks the Dockerfile's pnpm / Node versions; it is deliberately not part of the `worker` filter, which also gates `deploy-worker-dev`

### Claude Review (GitHub Actions)

- `claude-code-review.yml`: fires a Claude review automatically on every PR (`opened` / `ready_for_review` / `reopened`; not draft, not fork), with **no paths filter** — doc and config changes are reviewed too (six dimensions; the sixth reviews the docs/config diff specifically). The model is the `fable` family alias (always the latest Fable generation), so the `CLAUDE_CODE_OAUTH_TOKEN` secret must come from an account with Fable access; the workflow writes the resolved model id back into the review comment's footer afterwards. The review bot can only comment: `--disallowedTools` blocks `gh pr review` / `gh pr merge` / `gh pr close` plus Write / Edit, so approving and merging stay human decisions.
- `claude.yml`: triggered by tagging `@claude` in a PR / issue comment (including a reply to an inline review comment), for re-review after fixes and for questions; it runs the latest Fable through `--model fable` as well. Code suggestions go inline in the comment — the job is `contents: read` and never commits or pushes.

### CD (GitHub Actions)

| Trigger                             | Action                                                                                                                                                                                                                                                                                             |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merge to `main` + `worker/` changed | Deploy the **dev** Worker only (`deploy-worker-dev`)                                                                                                                                                                                                                                               |
| Merge to `main` + `pwa/` changed    | Deploy the PWA to the **dev** Cloudflare Pages project `moo-family-bookshelf-dev` (`deploy-pwa-dev`)                                                                                                                                                                                               |
| Merge to `main` + `site/` changed   | Deploy GitHub Pages (`deploy-pages`)                                                                                                                                                                                                                                                               |
| Git tag `v*`                        | Deploy the **production** Worker and PWA (`deploy-worker-prod` deploys the backup Worker first, unless repo variable `KV_BACKUP_DEPLOY` is `false`, then the API Worker; `deploy-pwa-prod` runs in parallel), build the Extension → `.zip` → GitHub Release, then build & submit the Firefox build |

A merge to `main` never reaches production: everything a user runs ships on the tag. The production Worker is live minutes after the tag, while the Extension waits for the store rollout (hours) and the PWA for the user's next reload — that gap is what the `**請更新擴充功能／PWA**` line in `.claude/rules/user-facing-copy.md` (Rule 8) exists for.

Release body: the release job reads `docs/release-notes/v<X.Y.Z>.md` (curated, bilingual) and puts it at the top of the Release, then appends the commit list inside a `<details>` block plus a Full Changelog link. That file is produced by `/bump-ver` and MUST exist in the commit the tag points at; when it is missing, the release job falls back to the auto-generated commit list and prints `::warning::`. **Run `/bump-ver` BEFORE tagging** — the other order takes the fallback.

When `CHANGELOG.md` is written: between releases, every `/develop` run writes its user-observable change into the `## 未釋出` section at the top of the file, in the same commit as the change, and **never** into an already-tagged `## vX.Y.Z` entry — a version entry is frozen the moment its tag exists. `/bump-ver` is the only step that renames `## 未釋出` to the new version heading, and it only adds bullets for commits that section does not describe yet. Full detail: `.claude/rules/user-facing-copy.md` → "Where a change is recorded".

### Secrets

`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (Worker and PWA deploys), `KV_NAMESPACE_ID_DEV`, `KV_NAMESPACE_ID_PROD` (substituted into `wrangler.toml` by the Worker deploys; also substituted into `wrangler.backup.toml` by `deploy-worker-prod`, which deploys the backup Worker before the API Worker on a tag), `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` (Firefox add-on submission), `CLAUDE_CODE_OAUTH_TOKEN` (the two Claude review workflows). `GITHUB_TOKEN` is also used, but GitHub provides it automatically — nothing to configure.

### Dev Script Maintenance Note

`extension/package.json`'s `dev` and `dev:remote` use an explicit `concurrently` list rather than the `pnpm:dev:*` wildcard, so the `dev:remote:*` sub-scripts are not picked up twice. When adding a Vite entry (a new content script or vite config file), update the list in BOTH scripts.

## Coding Style

- Language: TypeScript (ESM). Strict typing; avoid `any`.
- UI components: React functional components with hooks.
- Naming: `camelCase` for variables/functions, `PascalCase` for components/types, `UPPER_SNAKE` for constants.
- Keep files concise. Production sources under `extension/src/`, `pwa/src/` and `shared/src/` are capped at 200 lines by ESLint `max-lines` (error); files that were already longer are pinned in each package's `eslint.config.js` allowlist and may only shrink — see `.claude/rules/frontend.md` → Coding Conventions. `worker/` is not under that rule: aim for under 300 LOC per file there. Split when it improves clarity.
- Comments: English, for non-obvious logic only, at most two lines each. A test file's header, an exported function's JSDoc, a comment a rule or `docs/` file points to by name, and workflow YAML comments may run longer (`.claude/rules/global.md` → Language).
- CSS: Tailwind CSS utility classes preferred. Avoid inline styles for complex layouts.

### Boolean Convention

- All boolean-like fields in API payloads and KV storage **must** use the `BoolFlag` enum, never `true | false` or raw `0 | 1` literals.
- On the CLIENT side `BoolFlag` is defined once, in `shared/src/api/types.ts`, and re-exported by `extension/src/api/types.ts` (and onward by `extension/src/api/client.ts`) and by `pwa/src/api/client.ts`, so every existing import path still works. The Worker keeps its OWN deliberately independent declaration in `worker/src/kv/schema.ts` (it consumes no client-side wire types from `shared/`); the two declarations must stay value-identical:
  ```typescript
  export enum BoolFlag {
    FALSE = 0,
    TRUE = 1,
  }
  ```
  That parity — and the same one for `BorrowStatus` / `BorrowRequest` (`shared/src/borrow/types.ts` vs `worker/src/kv/schema.ts`) — is pinned by the tripwire `worker/tests/unit/sharedEnumParity.test.ts`, which runs in `worker-check` for a change on EITHER side (its path filter covers `worker/**` and `shared/**`). Renumbering or adding a member on one side alone fails CI.
- This applies to: `isShared`, `isArchived`, `syncArchived`, and any future boolean flags.
- Type definitions: use `BoolFlag` (not `boolean` or `0 | 1`).
- Comparisons: use `=== BoolFlag.TRUE` or `=== BoolFlag.FALSE`.
- Toggle pattern: `value === BoolFlag.TRUE ? BoolFlag.FALSE : BoolFlag.TRUE`.
- Why: `true === 1` is `false` in JavaScript strict equality, causing cross-platform bugs between Extension and PWA.

## Data Model

Two-layer data architecture:

1. **Personal sharing settings** (`user:{user_id}`) — per-user, persists across family changes.
   - Contains: book list with per-book `is_shared` flag, display name, last updated timestamp, and the server-owned `removedUnsharedBookIds` (ids of books removed while not shared — recomputed only by `PUT /api/user/:id/books`, ignored when a client sends it, capped at 1000 ids of at most 32 characters).
   - A book may also carry `seriesId` / `seriesTitle` / `seriesOrder`, read from Readmoo by the Extension sync for the family shelf's series view: all three or none (`parseBookSeries`), left out of the whole list when they would push a full PUT over 2 MB, and never copied into a public-shelf snapshot.
   - All books default to `is_shared: false`. New purchases also default to false, unless the user turned on 新書預設開放 (`newBookDefaultShared: BoolFlag.TRUE`, stored in its own key `newbookdefault:{user_id}` — written only by `PUT /api/user/:id/new-book-default`, merged into the `GET /api/user/:id/books` response, never touched by any books write path): the Extension sync then marks books new to the server as shared.
   - Four device-style settings follow the account instead of the browser (#460): `syncArchived`, `autoSyncInterval`, `storePageChipEnabled`, `floatingIconSize`, stored together in their own key `settings:{user_id}` (every field optional; no TTL) — read by `GET /api/user/:id/settings`, written only by `PATCH /api/user/:id/settings` (`settings` overwrites, `ifAbsent` fills only fields the server has no value for), deleted with the account. The client keeps a local copy and follows the server.
   - The ids of the books the account has borrowed live in `borrowedbooks:{user_id}` (`{ bookIds: string[] }`, oldest first, at most 2000, no TTL) — read by `GET /api/user/:id/borrowed-books`, written only by the server in the background (`rememberLoans`, `worker/src/services/borrowedBooks.ts`) from LENT / RETURNED borrow records, kept across families, deleted with the account.
   - Browser push subscriptions for borrow notifications live in `push:{user_id}` (`{ subscriptions: [{ endpoint, p256dh, auth, tokenHash, createdAt, refreshedAt }] }`, at most 10, 30-day `expirationTtl` refreshed on every write; `tokenHash` = the login that registered it, and nothing is sent once its `token:{tokenHash}` is gone) — written by `PUT /api/user/:id/push` / `POST /api/user/:id/push/remove`, pruned / refreshed by the borrow-notify write-back, deleted with the account, never backed up. Only exists when the Worker has VAPID keys (`worker/DEPLOY.md` → 借閱通知（選用）).
   - Changes require explicit "save" action before syncing to server.

2. **Family group** (`family:{family_id}`) — list of member user IDs.
   - At most 2 members (`maxMembers`, set on create in `worker/src/routes/family.ts`; a further join answers `FAMILY_FULL`). Test fixtures with three members do not mean more are supported.
   - Family bookshelf is a dynamic aggregation query, not stored independently.
   - Reverse lookup: `member:{user_id}` → `family_id`.

## Sync Code Format

```
moo-{family_id_short}            # default API
moo-{family_id_short}@{host}     # custom API endpoint
```

The `@host` segment auto-configures the API endpoint for invited members, ensuring all family members use the same backend.

## Dialog State Machine

```
Open Dialog → has family_id?
  No  → Onboarding (create / join family)
  Yes → Main view (tabs: Family Shelf | Personal Shelf | Settings)
```

Family membership is the gate for all features. Without a family, only onboarding is accessible.

## API Endpoints

This table is compared against the routes the Worker actually registers by `worker/tests/unit/agentsApiTable.test.ts` (method + path; one row more or fewer fails CI). Descriptions of the 40 `createRoute` rows are each route's `summary` and are not checked; the four Meta rows come from `worker/src/index.ts`.

### Authentication

| Method | Path                | Description                         |
| ------ | ------------------- | ----------------------------------- |
| `POST` | `/api/auth/lookup`  | Look up family membership by userId |
| `POST` | `/api/auth/refresh` | Refresh auth token                  |

### Personal Settings

| Method   | Path                             | Description                                                        |
| -------- | -------------------------------- | ------------------------------------------------------------------ |
| `GET`    | `/api/user/:id/books`            | Get user books                                                     |
| `PUT`    | `/api/user/:id/books`            | Save user books                                                    |
| `PATCH`  | `/api/user/:id/books`            | Partially update user books (diff-only)                            |
| `PUT`    | `/api/user/:id/new-book-default` | Save the caller's new-book default-sharing setting                 |
| `PUT`    | `/api/user/:id/family-prefs`     | Save per-viewer family-shelf preferences (hidden and/or favorites) |
| `GET`    | `/api/user/:id/settings`         | Get the caller's account settings                                  |
| `PATCH`  | `/api/user/:id/settings`         | Update the caller's account settings                               |
| `GET`    | `/api/user/:id/borrowed-books`   | Get the ids of the books the caller has borrowed                   |
| `GET`    | `/api/user/:id/push`             | Get push notification config                                       |
| `PUT`    | `/api/user/:id/push`             | Register a push subscription                                       |
| `POST`   | `/api/user/:id/push/remove`      | Remove a push subscription                                         |
| `DELETE` | `/api/user/:id`                  | Delete user account                                                |

### Verification & Login

| Method | Path                            | Description                                              |
| ------ | ------------------------------- | -------------------------------------------------------- |
| `GET`  | `/api/user/:id/verify`          | Get verification method                                  |
| `PUT`  | `/api/user/:id/verify`          | Set or change verification method                        |
| `POST` | `/api/user/:id/verify/otp`      | Generate OTP code                                        |
| `GET`  | `/api/user/:id/verify/prompted` | Get whether the user was prompted to set up verification |
| `POST` | `/api/user/:id/verify/prompted` | Mark user as prompted for verification                   |
| `POST` | `/api/user/:id/qr-token`        | Generate QR token for verification bypass                |

### Public Shelf

| Method   | Path                                              | Description                     |
| -------- | ------------------------------------------------- | ------------------------------- |
| `GET`    | `/api/user/:id/public-shelf`                      | List user public shelves        |
| `POST`   | `/api/user/:id/public-shelf`                      | Create a public shelf           |
| `PUT`    | `/api/user/:id/public-shelf/:shelfId`             | Update a public shelf           |
| `POST`   | `/api/user/:id/public-shelf/:shelfId/reset-token` | Reset public shelf share token  |
| `DELETE` | `/api/user/:id/public-shelf/:shelfId`             | Delete a public shelf           |
| `GET`    | `/api/public/:shareToken`                         | Get public shelf by share token |

### Family Group

| Method   | Path                                      | Description                                   |
| -------- | ----------------------------------------- | --------------------------------------------- |
| `POST`   | `/api/family`                             | Create a new family                           |
| `POST`   | `/api/family/:id/join`                    | Join an existing family                       |
| `DELETE` | `/api/family/:id/member/:uid`             | Remove a member from the family               |
| `DELETE` | `/api/family/:id/kicked/:uid`             | Clear a member's removal tombstone (un-kick)  |
| `GET`    | `/api/family/:id/members`                 | List family members                           |
| `PUT`    | `/api/family/:id/member/:uid/displayName` | Update member display name                    |
| `PATCH`  | `/api/family/:id/member/:uid`             | Update member settings (canLend, readmooName) |
| `PUT`    | `/api/family/:id/transfer`                | Transfer family ownership                     |
| `PUT`    | `/api/family/:id/endpoint`                | Update family API endpoint                    |

### Family Bookshelf

| Method | Path                        | Description                     |
| ------ | --------------------------- | ------------------------------- |
| `GET`  | `/api/family/:id/bookshelf` | Get aggregated family bookshelf |

### Borrow

| Method  | Path                           | Description                            |
| ------- | ------------------------------ | -------------------------------------- |
| `POST`  | `/api/family/:id/borrow`       | Create a borrow request                |
| `POST`  | `/api/family/:id/borrow/batch` | Create several borrow requests at once |
| `GET`   | `/api/family/:id/borrow`       | List family borrow requests            |
| `PATCH` | `/api/borrow/:requestId`       | Update borrow request status           |

### Meta

| Method | Path                 | Description                                                       |
| ------ | -------------------- | ----------------------------------------------------------------- |
| `GET`  | `/`                  | Health check                                                      |
| `GET`  | `/api/version`       | Report apiVersion / serverVersion for client compatibility checks |
| `GET`  | `/api/_openapi.json` | OpenAPI 3.1 document (dev mode only; 404 in production)           |
| `GET`  | `/api/_docs`         | Swagger UI (dev mode only; 404 in production)                     |

## Security & Privacy Rules

- **Transport security**: all data protected by TLS in transit and auth tokens for access control.
- **Default closed**: every book defaults to not-shared. The ONLY auto-share is 新書預設開放 (#238): the user's own toggle in Settings, off by default, IS the opt-in. With it on, the Extension sync (`extension/src/sync/autoShare.ts`) marks books new to the server as shared — never on the first sync, never for more than `AUTO_SHARE_MAX_NEW` (100) new books at once, never for the target of a resolved id change (rename or legacy-id resolution) or any new id whose title matches a saved book this scrape did not find (an unpaired id change), never for an archived book, never for a book removed from the server list while not shared (tombstoned in `removedUnsharedBookIds` — newest 1000 only; accepted residual: a tombstone dropped by a stale no-CAS write within the ~60s KV read window, see `docs/architecture.md` → 個人開放設定 API). Nothing else may auto-share.
- **Save to sync**: changes only upload after explicit save action.
- **Unbind isolation**: leaving a family immediately removes user from member list; other members can no longer see their books.
- **Settings persist**: personal sharing preferences survive family unbind/rebind.
- **Minimal data**: no accounts, no email, no tracking. The display name (pre-filled from Readmoo, editable) is stored and shown to family members, so public copy must not claim "no personal data".
- Never commit secrets, API keys, or `.dev.vars` / `.env` files.
- Content Script only reads publicly visible book information from the Readmoo page; never touch account credentials.

## Configurable API Endpoint (BYO Backend)

- Extension and PWA both support custom API endpoint URL in settings.
- Default: project's public Cloudflare Worker.
- Self-hosters: fork `worker/`, deploy to own Cloudflare account, set URL in Extension/PWA.
- All family members must use the same endpoint. The sync code `@host` segment handles this automatically.

## Commit & PR Guidelines

- Commit messages: English, concise, action-oriented (e.g., `feat: add personal shelf toggle UI`).
- Follow conventional commits: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`.
- Group related changes; avoid bundling unrelated refactors.
- Run `pnpm lint` and `pnpm test` before pushing. CI will block merges with failures.
- Branch fresh from `origin/main` (unless continuing an existing branch) and name it `<type>/<short-kebab-slug>` — a conventional type + concise task slug (e.g. `fix/dropdown-scroll-dismiss`), never an opaque auto-generated name. Before the first commit, confirm `git log origin/main..HEAD` holds only your own work so an unrelated branch/worktree's commits don't leak into the PR. Full detail: `.claude/rules/global.md` → "Branch & Worktree Hygiene".

### Replying to the review bot

`claude-code-review.yml` auto-reviews a PR on open / ready_for_review / reopen only — it deliberately does NOT listen to `synchronize`, so **a push never re-triggers a review**. Re-review is human-triggered by tagging `@claude`, which `claude.yml` picks up from the PR comment box or an inline review-comment reply.

- **Always reply** to a review, listing each finding and how it was handled (fixed → commit sha / accepted as residual risk / declined with reason). Reply in 繁體中文, like every other bot-facing message.
- **Tagging `@claude` re-runs the review workflow** (one Actions run + token spend). It only fires from a human account — `claude.yml` guards on `sender.type != 'Bot'`, so a bot's own comment can never wake it, while a reply posted through the user's `gh` account does.
- **Ask the user before adding `@claude`** — never tag on your own initiative. Recommend it after CRITICAL / WARNING fixes where a re-check has value; say it is likely unnecessary for comment-only or NITPICK-only changes. The user decides.
- Editing an existing comment triggers nothing (`issue_comment: [created]` only) — a re-review needs a NEW comment.

## Documentation

- Project docs: `docs/` (architecture, plan, privacy policy).
- Self-hosting guide: `worker/DEPLOY.md`.
- Public landing page: `site/index.html` (deployed via GitHub Pages).
- Docs language: 繁體中文 for all user-facing documentation.

## Collaboration Notes

- When answering questions, verify in code first; do not guess.
- Bug investigations: read related source code before concluding.
- Do not edit `node_modules`.
- Keep `pnpm-lock.yaml` in sync when changing dependencies.
- Out-of-scope P0/P1 found mid-task → record it with `gh issue create` (an exploitable security flaw not yet fixed goes to a private Security Advisory instead, and nothing public describes it until the fix ships) — created ONLY by the session that owns the run (the `/develop` orchestrator, or the main session outside `/develop`); a dispatched agent surfaces the item in its structured return and never calls `gh` itself (tier label `P0` / `P1`; body carries the tier, exact `file:line`, the consequence of leaving it unfixed, and whether a failing check can be written; English imperative title). Labeling is best-effort — if the label cannot be attached, still create the issue and prefix the title with `[P0]` / `[P1]`. Never open a worktree for it, never spawn a follow-up task chip, never widen the current task. P2 and non-goals are not raised at all. Worktrees are only for tasks the user explicitly starts; if `gh` is unavailable or issue creation fails, list the item in the final report instead of dropping it. Full detail: `.claude/rules/change-triage.md` → "Disposition of out-of-scope P0/P1".
- PWA limitation: cannot scrape Readmoo book lists (no Content Script). Personal shelf management requires at least one sync from desktop Extension first.

## Agent Orchestration & Rules Layout (`.claude/`)

All development and design go through a **single skill entry: `/develop`**. It triages intent
(CODE vs DESIGN) and dispatches role agents — it never writes code or assets itself.

```
.claude/
├── rules/          # project rules — loaded by Claude Code itself, and Read up front by the role agents
│   ├── global.md       # universal architecture / performance / lifecycle / side-effects
│   ├── frontend.md     # Extension + PWA (React/TS) conventions
│   ├── backend.md      # Worker (Hono/KV) conventions
│   ├── test.md         # test framework, locations, coverage
│   ├── change-triage.md # severity gate applied before proposing any unsolicited change
│   ├── user-facing-copy.md # plain-language rules for CHANGELOG / release notes / site / UI strings
│   └── security-ux-invariants.md
├── agents/         # role agents (invisible in the slash menu)
│   ├── coder.md  tester.md  reviewer.md  security-auditor.md  designer.md  goldfish.md
│   ├── references/designer/{pencil-mockup,logo,icon,banner}.md
│   └── references/goldfish/{VENDORED.md,LICENSE}   # provenance of goldfish.md (Google EGM, Apache-2.0)
├── reports/        # retro reports — written by /develop's retro (offered once per run, at the commit gate), consumed & cleared by /distill
├── runs/           # one <slug>/PLAN.md per in-flight /develop run (決定 / 計畫 / 金魚審查 / Fix Cycle Log) — drafted after the decision gate, reviewed by the goldfish, marked 已 GO at GO so a later session can resume, deleted or kept at the commit gate
└── skills/         # slash-menu entries
    ├── develop/        # SKILL.md (router) + references/{code-cycle,design,retro}.md
    ├── distill/        # fold retro reports into durable rules, then clear them
    ├── bump-ver/
    ├── project-init/
    └── speak-human-tw/ # vendored de-AI pass (MIT, see VENDORED.md) — run AUTOMATICALLY on CHANGELOG / release-notes / UI copy per rules/user-facing-copy.md Rule 9 — never invoked by the user as part of this project's process
```

- **`coder` / `tester` / `reviewer` are abstract.** `/develop` passes `scope` (`frontend`,
  `backend`, or `config` for repo configuration with no runtime code); the agent then `Read`s the
  matching `.claude/rules/*.md` (none for `config`) and runs the right commands.
  The Fix Cycle (CRITICAL auto-fix / SUGGESTION decision) lives in `/develop`, not in the agents.
- **`goldfish` is the fresh-context plan reviewer**, adapted from Google's Elephant-Goldfish Model
  (Apache-2.0; `.claude/agents/references/goldfish/VENDORED.md`). `/develop` dispatches it on the
  `PLAN.md` draft between the execution plan and the GO gate — full cycle only, never in fix mode —
  with a `persona` (`implementation-readiness` / `codebase-details`, plus `design-critic` when the
  plan touches an API contract, a KV schema or a timer). It reads no conversation and no startup
  `CLAUDE.md` (a path-scoped rule file still loads when it opens a matching source file — a
  convention check, not plan context); the orchestrator (the Elephant) classifies its findings for the user as
  🟢 建議修 / 🟡 可修可不修 / 🔴 不成立 and re-audits at most once
  (`.claude/skills/develop/references/code-cycle.md` → "Goldfish plan review").
- **Why a top-level `.claude/rules/` here (not per-area role files):** moo is a single repo with
  just one FE/BE split, so one shared set of rules — sliced by **scope/concern** (`frontend.md`,
  `backend.md`, `test.md`, `global.md`) — has the least duplication and fits well.
- **When to switch to the monorepo layout instead:** in a multi-subproject monorepo, each
  subproject's conventions diverge too much for one shared rules set, so
  rules are **pushed down** into each subproject's own `.claude/` and sliced by **role**
  (`coder.md`, `tester.md`, `reviewer.md`); the abstract agent reads `<subproject>/.claude/<role>.md`.
  Only adopt this for moo if FE/BE/PWA conventions later diverge enough that the shared rules stop fitting.
- `.claude/rules/` reaches an agent two ways. Claude Code loads the rule files itself, into the main
  session and into every dispatched subagent — a file without `paths` frontmatter at launch, a
  `paths`-scoped one when a matching file is read — and the role agents also `Read` their scope's
  file up front, so the rules are in hand before any analysis starts.
  `.claude/settings.json` is gitignored (personal, per-developer).

### Retro → Distill self-improvement loop

- **Retro (produce the report)**: every `/develop` run ASKS ONCE, at the end, whether to write a
  retrospective — the question rides in the commit-gate AskUserQuestion batch (fix mode included, no
  extra stop). Never automatic, never asked twice in one run. On a yes, the main session follows
  `develop/references/retro.md` and writes `.claude/reports/<MMDD_HHMM>.md` — written BEFORE the
  commit so it rides along in git with the feature. It records conclusions only (friction points,
  L#/E# proposals, KPIs) and **applies no proposal**. Why the question came back to the run's end
  (2026-09-16): the report is the only process record that reaches git, and therefore the only one
  visible across machines and collaborators — "ask for it when you think of it" means, in practice,
  nobody ever does.
  The report file itself is 繁體中文; these instructions are not.
- **Distill**: once several reports have accumulated, the user periodically invokes `/distill`. It
  aggregates the proposals across all reports (a lesson recurring in more than one report ranks
  highest), takes a per-item adoption decision from the user, applies the adopted ones to
  git-tracked targets (`.claude/rules/`, skills, agents, `AGENTS.md`), and finally clears the
  consumed reports. Reports are volatile raw material; the rule files are the durable product.

## Local Agent Hooks (optional)

`.claude/hooks/block-ps-herestring.js` is a `PreToolUse` hook that guards against a Windows/PowerShell footgun: using PowerShell here-string syntax `@'...'@` inside an agent's Bash tool. bash treats the leading/trailing `@` as literal characters, silently corrupting `git commit -m` / `gh pr create --body` text (a stray `@` ends up at the start and end). The hook denies any Bash command containing both `@'` and `'@`.

The script is checked into the repo, but `.claude/settings.json` is **gitignored** (personal, per-developer). To activate the hook on your machine, add this to your local `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR/.claude/hooks/block-ps-herestring.js\"",
            "shell": "bash",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

Only relevant when driving an agent from a Windows/PowerShell shell; harmless to skip otherwise.

## Final Note

I will have CodeX, Gemini, or other LLM review this project and report areas for improvement.
