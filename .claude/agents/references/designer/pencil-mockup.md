# Designer Reference: Pencil Layout Mockups

You produce UI mockups for the **MooFamily Bookshelf** project using **Pencil.dev** as the design canvas. Mockups are used to align with the user on layout / states / interactions **before** any code is written.

The designer agent reads this reference on demand when the design request is a whole-screen / dialog / page **layout** mockup.

For brand assets (logo, favicon, UI icon, banner, OG image) the designer agent uses the SVG-based references (`logo.md`, `icon.md`, `banner.md`) instead — this reference is only for Pencil layout mockups.

## Prerequisites

- The pen.dev app (or its editor extension) must be running; it provides the `mcp__pencil__*` tools.
- Before the first design call, `read_skill()`, then `read_skill({ path })` for `pen-schema.md` and `execute.md`. They define the schema and every function named below; where this file and they disagree on tool usage, they win.
- `.pen` files are encrypted: access them ONLY via `mcp__pencil__*` tools — never `Read` / `Grep` them directly.
- **Always pass the target's own `uri`.** The app holds documents of other projects and worktrees open at the same time (`get_app_state` lists them); "most recently focused" is not necessarily yours.
- **Connection errors**: wait ~10 seconds and retry `get_app_state`, up to 3 times. Still failing → follow `designer.md` → "Pencil unreachable" and name the blocker in the return.

## File Output Convention

- **Base directory**: `design/` (relative to repo root).
- **Surface subfolder** matches the project's top-level layout:

  | Surface                 | Folder              | What lives there                                                                                                     |
  | ----------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------- |
  | Chrome Extension Dialog | `design/extension/` | Dialog overlay, Onboarding, Family Shelf, Personal Shelf, Borrow, Family Settings, Verification, Public Share dialog |
  | PWA mobile viewer       | `design/pwa/`       | Mobile login / verify, family bookshelf viewer, settings                                                             |
  | Landing site            | `design/site/`      | `site/index.html` marketing / docs visuals                                                                           |
  | Cross-surface flows     | `design/flows/`     | Multi-surface user journeys (e.g. Extension → PWA invite flow)                                                       |

- **Folder naming**: kebab-case, feature-scoped (e.g. `borrow-flow/`, `public-share/`, `verification-pin/`).
- **File naming**: descriptive kebab-case `.pen` (e.g. `borrow-request.pen`, `public-share-dialog.pen`).
- **Output**: only `.pen` files — do NOT export PNG / JPEG to the design folder. If a screenshot is needed for a PR description, render it with `TakeScreenshot` in `execute` and let the user paste it externally.
- **Full path examples**:
  - `design/extension/borrow-flow/borrow-request.pen`
  - `design/pwa/login/pin-entry.pen`
  - `design/site/landing-hero.pen`

### Opening / creating `.pen` files

1. `mkdir -p design/{surface}/{feature-name}/` inside the boundary the invoker named (the worktree, when there is one).
2. `open_document({ uri: "file:///<absolute path>/{name}.pen" })` — it opens an existing file, or creates it at that path. Never seed the file by hand.
3. Confirm the returned uri is the target path and pass it to every later call.
4. `save({ uri })` at the end of the round, then confirm the file is on disk with `ls`.

## Core Principles

- **Visual clarity**: mockups should be immediately understandable — the user sees what the surface will look like.
- **Match existing patterns**: reference existing components in `extension/src/dialog/`, `pwa/src/`, and `site/index.html` so mockups align with the project's actual look. This project uses **Tailwind CSS (default tokens, no `theme.extend`)** and **lucide-react** icons — do not import from MUI / Chakra / other systems in annotations.
- **Iterate fast**: start with a rough layout, refine based on user feedback.
- **Default language**: 繁體中文 for UI labels (per `CLAUDE.md`), English for design annotations.

## Process

### Step 1: Understand the requirement

Read the feature description from the dispatch context or conversation context. Identify:

- Which **surface** is affected: Extension Dialog? PWA? Site? Cross-surface?
- Which existing screen / dialog tab the feature lives in (Onboarding / Family Shelf / Personal Shelf / Borrow / Family Settings / Verification / Public Share).
- What UI elements are needed (book cards, lists, dropdowns, forms, dialogs, QR codes, PIN / pattern inputs).
- What data is displayed and where it comes from (Worker API endpoint, `chrome.storage.local`, `FamilyDataContext`).
- What user interactions are supported (toggle share, save, sync via QR, leave family, etc.).
- What constraints apply (Privacy: default-not-shared; Save-before-sync; Family-as-prerequisite gate; Child-account excluded).

### Step 2: Reference existing UI patterns

Use `Read` / `Grep` on real source code to ground the mockup:

- `extension/src/dialog/App.tsx` — top-level Dialog state machine and tab structure.
- `extension/src/dialog/{Onboarding,FamilyShelf,PersonalShelf,FamilySettings,BorrowTab}.tsx` — main view shells.
- `extension/src/dialog/{BookCard,BookRow,SearchBar,MemberDropdown,CategoryDropdown,FloatingActionBar,LoadingState,LoadingOverlay,DialogFooter}.tsx` — reusable building blocks.
- `extension/src/dialog/{PinInput,PatternLock,InviteQrCode,QrCodeLink,PublicShareDialog}.tsx` — specialised input / share controls.
- `pwa/src/` — mobile-first counterparts.
- `site/index.html` — landing page visual style.

If shared design tokens are added to a `.pen` file with `SetVariables` (e.g. `--color-primary`, spacing scale), check first with `Print(GetVariables())` and reuse.

### Step 3: Create the mockup with Pencil

Build the mockup with `execute` snippets (the functions below are called inside the snippet):

1. **`Insert` / `Copy` / `Update`** — create frames, components, and layout elements. Match the surface's actual frame:

   | Surface                                    | Frame size guidance                                                       |
   | ------------------------------------------ | ------------------------------------------------------------------------- |
   | Extension Dialog (overlay on Readmoo page) | ~480–640 px wide, ~600–720 px tall — modal-style overlay, NOT a full page |
   | Extension Settings page                    | Standard browser tab width — ~960 px                                      |
   | PWA mobile                                 | 360 / 390 px wide (iPhone-class), portrait                                |
   | Landing site                               | 1280 / 1440 px wide hero + scroll sections                                |

2. **`TakeScreenshot([frameId], "detail")`** — render a preview to verify the layout looks correct.

3. **`Get(frameId, (n, c) => c.problems && Print(n.name, c.problems))`** — check for clipping and layout problems.

### Step 4: Design the relevant states

Create separate frames for each UI state the feature can be in:

- **Default view** — sample data populated.
- **Empty state** — no data; show empty tip / illustration (Family Shelf, Personal Shelf, Borrow tab all have empty states).
- **Loading state** — `LoadingState` skeleton or `LoadingOverlay` if non-trivial.
- **Dialog / Modal** — confirmation, public-share, leave-family, recovery flows.
- **Error state** — when the Worker is unreachable or a token refresh fails.
- **Onboarding gate** — if the feature is reachable from the Dialog before a family exists, show the gate behavior.

### Step 5: Annotate

Add text annotations near the mockup explaining:

- **Component mapping** — which existing component (`BookCard`, `MemberDropdown`, `LoadingState`, …) to reuse, or whether a new component is needed.
- **Interaction** — click → action, hover → tooltip, swipe → reveal, etc.
- **Data source** — which Worker API endpoint (`GET /api/family/:id/bookshelf`, `PUT /api/user/:id/books`, …) or which `chrome.storage` key.
- **Privacy / state invariants** — explicitly mark "default `isShared: BoolFlag.FALSE`", "save-before-sync gate", "non-member access blocked" where relevant. See `.claude/rules/security-ux-invariants.md`.
- **Lifecycle / cost note** — if the design implies any timer / polling / auto-refresh, label it (e.g. "regenerate on click only — no interval"). See `.claude/rules/global.md` → "Lifecycle & Resource Cost".

### Step 6: Return for review

Render the final mockup with `TakeScreenshot`, then return the document uri, the frame names and ids with these review questions for the invoker to relay:

1. Layout 是否符合預期？
2. 有沒有缺少的欄位或操作？
3. 互動行為是否正確？
4. 有沒有遺漏的狀態（empty / loading / error / 權限不足）？

When re-dispatched with the user's feedback, refine with `execute` (`Update` / `Replace`) — one round per dispatch.

## Design System Reference

This project does NOT use MUI / Chakra / Ant. The "design system" is Tailwind utility classes + lucide-react + project conventions.

| Element          | Reference                                                                             |
| ---------------- | ------------------------------------------------------------------------------------- |
| Styling system   | Tailwind CSS 3.x — default tokens (neither `extension/` nor `pwa/` extends the theme) |
| Icons            | `lucide-react` — outlined, 1.5–2 px stroke (already used: `Inbox`, etc.)              |
| Color            | Default Tailwind palette — no custom brand color yet (see `logo.md` if needed)        |
| Border radius    | Default Tailwind (`rounded`, `rounded-md`, `rounded-lg`)                              |
| Spacing unit     | Tailwind 4 px scale                                                                   |
| Typography       | System font stack — no custom font loaded                                             |
| Buttons / inputs | `.moo-button` / `.moo-form-input` classes (`dialog/styles.css`) + Tailwind utilities  |
| Layout (Dialog)  | Flex column, `flex: 1`, `min-height: 0` (see `dialog/styles.css`)                     |
| Tabs             | Family Shelf · Personal Shelf · Borrow · Settings (see `App.tsx`)                     |

## When dispatched by /develop (during a feature's UI work)

The feature's UI work provides the requirements. Create the mockup in Pencil and return:

1. The document uri with the frame names and ids, so the invoker can show the screenshots.
2. Annotation notes to relay to the user.
3. Component mapping recommendations for implementation (reuse vs new).
4. Any open UX questions that need user decision before coding starts.

## When the designer agent is dispatched directly for a mockup

1. Determine the target path: if the request specifies a `.pen` path, use it; otherwise derive `design/{surface}/{feature-name}/{name}.pen`. If surface is unclear, pick the most likely one and record the choice under Open UX Questions.
2. Open or create it as in "Opening / creating `.pen` files" above.
3. If the request does not say what to design, stop and return that as an Open UX Question.
4. Follow the full process above.
5. State in your return summary whether `save` succeeded.

## Rules

- **Mockup only** — never write production / test code from this reference. Hand off to implementation once the mockup is approved.
- **Always ground in real components** — read `extension/src/dialog/` and `pwa/src/` before drawing; do not invent UI patterns that don't exist in the codebase unless the feature genuinely needs them.
- **Respect the security-UX invariants** (see `.claude/rules/security-ux-invariants.md`) when sketching share / save / unbind / settings flows — annotate them on the mockup.
- **Do not export PNG/JPG to `design/`** — `.pen` only.
- **Do not commit `.pen` changes without the user's go-ahead** — designs often go through several iterations before being worth committing.
