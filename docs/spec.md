# Spec: Claude Center

Status: approved 2026-12-09 · Terms: see `../CONTEXT.md`
Interview, mockups, and spike log: https://claude.ai/artifact/TC5z1aFUwvzdxxaZ1rjTsT

## Objective

Claude Center is a macOS app for one user (Jeremy). It shows every Gate stop across his Sessions,
renders the full Gate plan, and lets him answer with a Decision without a visit to Warp.

User stories:

- As Jeremy, I see a list of Sessions that wait for me, grouped above the Sessions that work.
- As Jeremy, I read the Risks, Open questions, and Recommendations of a Gate plan at a glance, and
  I can open the full plan as rendered markdown.
- As Jeremy, I click **Go with recommendations**, and Claude continues in that Session.
- As Jeremy, I override one Open question and keep the other recommended answers.
- As Jeremy, I send **Ask a question** or **Modify** text, and Claude answers or revises the plan
  in that Session.

Design constraints (decided in the interview, do not reopen):

| Constraint | Reason |
| --- | --- |
| Sessions stay in Warp. The app sends no keystrokes. | Warp has no send-text API. |
| A waiting Session ends its turn and stays idle. No blocking tool call. | BlackFlare must see it as idle (Mac can sleep, "waiting" banner fires). |
| Delivery goes through the Inbox socket. | Spike: an idle Session starts a new turn from a socket message. |
| The plan gate accepts a Decision record. | Socket messages are `origin.kind: "peer"`; the gate counts only `"human"`. |
| Protection is against accidental self-approval only. No signing. | Jeremy chose the simple option. |
| Gate plans use a fixed section format. | The app must parse Risks, Open questions, Recommendations. |

## System parts

| Module id | Lives in | Responsibility | Depends on |
| --- | --- | --- | --- |
| `plan-format` | `~/.claude/CLAUDE.md` plan rules | Fixed sections in every Gate plan | — |
| `decision-record` | `~/.claude/hooks/plan-gate.mjs`, `~/.claude/settings.json` | Gate accepts a `go` Decision record; Claude may not write records | — |
| `session-reader` | `claude-center/src/main/` | Find Sessions, detect Gate stops, parse Gate plans | `plan-format` |
| `decision-sender` | `claude-center/src/main/` | Write Decision records, send Wake messages | `decision-record` |
| `inbox-ui` | `claude-center/src/renderer/` | Sidebar, Decision card, plan view, actions | `session-reader`, `decision-sender` |

Build order: `plan-format`, `decision-record` → `session-reader` → `decision-sender` → `inbox-ui`.

### `session-reader`

Facts from the spike (Claude Code 2.1.340):

- Each live Session has `~/.claude/sessions/<pid>.json` with `pid`, `sessionId`, `cwd`, `name`,
  `kind` (`interactive` or `bg`), `status` (`idle` or `busy`), and `messagingSocketPath`.
- The transcript is `~/.claude/projects/<cwd slug>/<sessionId>.jsonl`.

Rules:

1. Watch `~/.claude/sessions/` and each Gate plan with FSEvents (Node `fs.watch`). Do not poll faster
   than once in 5 s as a fallback.
2. Drop a registry entry when its `pid` is not alive (`process.kill(pid, 0)` fails). Stale files exist.
3. Gate plan path = the gate's own rule: strip `/.claude/worktrees/<name>` from `cwd`, then
   `~/.claude/plans/gate-<cwd without leading "/", "/" → "-">.md`. Share this function with the gate
   (one source, copied with a test that checks both give the same path).
4. A Session is a **Gate stop** when all are true:
   - `status` is `idle`;
   - its Gate plan exists;
   - the plan file is newer than the last typed human turn in the transcript (a Session with no typed turn is not a stop);
   - no `go` Decision record matches the current plan hash.
5. Session label = the client name. Use `name` from the registry; fall back to the last folder of `cwd`.

### `plan-format`

Add these sections to the plan rules in `~/.claude/CLAUDE.md`, after **Items**:

```markdown
## Risks
- [high] Prod migration runs before merge; it needs its own go
- [medium] Resend domain is not verified on prod yet

## Open questions
- Close PR 19 before merge? — Recommended: yes, it duplicates this work
- Migrate dev, then prod, with separate gos? — Recommended: yes

## Recommendations
- Email login only; drop the SSO placeholders
```

Parser rules:

- Sections are found by `##` heading text, case-insensitive.
- Risk level = `[high]`, `[medium]`, or `[low]` at the line start; no tag = `medium`.
- An Open question line splits on ` — Recommended: `. A line without it shows with no recommended
  answer, and **Go** stays disabled until Jeremy gives an Override.
- A missing section shows as "none". A plan with none of the three sections still shows; the card
  then says "Plan has no fixed sections" and links to the full plan.
- Summary line = the first paragraph of `## Context`.

### `decision-record`

Directory: `~/.claude-center/decisions/` (outside `~/.claude`, so the gate's `PLAN_DIR` allow rule
does not cover it).

One file per Decision: `<sessionId>-<epoch ms>.json`.

```json
{
  "sessionId": "00000000-0000-4000-8000-000000000000",
  "planPath": "/Users/<you>/.claude/plans/gate-Users-<you>-git-example.md",
  "planSha256": "<hash of the plan bytes at decision time>",
  "decision": "go",
  "overrides": [{ "question": "Migrate dev, then prod, with separate gos?", "answer": "Dev only now" }],
  "text": null,
  "images": [],
  "at": "2026-12-09T15:04:05.000Z"
}
```

`decision` is `go`, `ask`, or `modify`. `text` holds the Ask or Modify words. `images` lists the absolute
paths of the Attachments (empty for a `go`; a `go` with images is refused).

Attachments: `~/.claude-center/attachments/<sessionId>-<epoch ms>-<n>.<png|jpg>` (dir 0700, files 0600),
never in `decisions/`. Main checks each image before any file is written: PNG or JPEG by magic bytes
(the claimed type must match), 5 MB at most, 5 images at most per send. On app start, main deletes
Attachments older than 7 days.

Gate change (`plan-gate.mjs`): after the human-turn check fails, allow when a record exists with
`decision: "go"`, the same `sessionId` (from hook input `session_id`), the same `planPath`, and a
`planSha256` equal to the hash of the plan file now. A changed plan therefore needs a new Decision.
The gate keeps "fails open on any error".

Write protection (accidental only), in `~/.claude/settings.json` `permissions.deny`:

- `Edit(~/.claude-center/**)` (it also covers `Write`)
- `Bash(*claude-center/decisions*)`

Add one line to the plan rules in `~/.claude/CLAUDE.md`: "Never create, edit, or delete files in
`~/.claude-center/`. Read Decision records there; they are Jeremy's Decisions."

### `decision-sender`

On a Decision:

1. Write the Decision record (temp file + rename, so the gate never reads half a file).
2. Connect to `messagingSocketPath` and send one line:
   `{"type":"user","message":{"role":"user","content":"<Wake message>"}}\n`, then close.
   No auth line (optional on macOS). The socket sends no reply.
3. Mark the card "sent". It leaves the list when the Session becomes `busy`.
4. If the connect fails, keep the record, show "Session not reachable", and offer
   **Copy go and open Warp** (copies "go" to the clipboard and activates Warp).

Wake message text (Claude reads it as a peer message, so it points at the record and does not ask
for trust):

- `go`: `Claude Center: Decision record <path> holds Jeremy's go for <planPath>. Read it, apply any
  overrides, and continue the plan.`
- `ask`: `Claude Center: Decision record <path> holds a question from Jeremy about <planPath>.
  Read it and answer. Do not change the plan.`
- `modify`: `Claude Center: Decision record <path> holds changes from Jeremy for <planPath>.
  Read it, revise the plan, and stop at the gate again.`

With images, an `ask` or `modify` Wake message ends with: `It has N image(s) from Jeremy: <path>, <path>.
Read each one.` With no images, the text is as above.

### `inbox-ui`

Matches the two mockups in the interview doc.

- Window: sidebar (Waiting for you, then Working) + Decision card.
- Sidebar: "Waiting for you" lists every Gate stop ("Plan gate") and every Turn end ("Your turn"),
  oldest first. "Working" lists the other Sessions: busy ones, and idle ones with no assistant message yet.
- Turn end card: title (`<Session label> · Your turn`), "waiting N min", the last assistant message as
  safe markdown, and **Ask** (⌘⇧A) with a text box and **Send to session** (⌘↩). The text goes inline in
  the Wake message (`Claude Center: a message from Jeremy: <text>`). No Decision record is written.
  Pasted images go only in the Wake text, after a blank line: `It has N image(s) from Jeremy: <paths>. Read each one.`
- Decision card: title (`<Session label> · <plan title>`), "waiting N min", Risks with a colored
  dot per level, Open questions with an **Accepted** / **Overridden** chip, Recommendations,
  **Open full plan**.
- Actions: **Go with recommendations** (reads **Go with N overrides** when there are overrides),
  **Ask a question**, **Modify**. Ask and Modify share one text box and a **Send to session** button.
- Paste: both text boxes (Decision card and Turn end card) take pasted PNG and JPEG images. Each shows as a
  chip with a thumbnail and a remove button. A refused paste (other type, over 5 MB, a 6th image) shows a
  line under the chips. Text is still required. The bytes go to main only on Send.
- Full plan: rendered GitHub-flavored markdown, including tables, in its own pane.
- Keyboard: every action is reachable without the mouse.
- No notifications (BlackFlare sends them). App badge = the "Waiting for you" count (Gate stops + Turn ends).

## Tech Stack

Decided: Electron + React + TypeScript, so the whole app is in a language
Jeremy reviews as a peer.

- Electron (latest stable), `electron-vite` for build, `electron-builder` for a local `.app`.
- React 19, `react-markdown` + `remark-gfm` for plan rendering.
- Node built-ins only in the main process: `net` (Unix socket), `fs.watch`, `crypto`.
- Vitest for unit tests.

## Commands

```
Install: npm install
Dev:     npm run dev
Test:    npm test
Lint:    npm run lint
Build:   npm run build && npm run package   # makes dist/mac-arm64/Claude Center.app
```

Gate tests run with Node's test runner: `node --test ~/.claude/hooks/plan-gate.test.mjs`.

## Project Structure

```
claude-center/
  CONTEXT.md            → ubiquitous language
  docs/spec.md          → this spec
  src/main/             → session-reader, decision-sender (Node, no UI)
  src/preload/          → typed bridge, the only API the renderer sees
  src/renderer/         → inbox-ui (React)
  test/                 → Vitest unit tests; fixtures/ holds sample plans and registry files
```

The gate files stay in `~/.claude/hooks/`; they are not in this repo.

## Code Style

```ts
/** A Session is a Gate stop when it is idle and its plan is newer than the last typed human turn. */
export function isGateStop(
  s: Session,
  plan: GatePlan | null,
  lastHumanMs: number | null,
  records: DecisionRecord[],
): boolean {
  if (s.status !== "idle" || !plan) return false;
  if (lastHumanMs === null || plan.mtimeMs <= lastHumanMs) return false;
  return !records.some((r) => r.decision === "go" && r.planSha256 === plan.sha256);
}
```

- Names come from `CONTEXT.md`. Pure functions for parsing and detection; I/O at the edges.
- The renderer has no Node access. The preload exposes a small typed API.

## Testing Strategy

| Level | What | Where |
| --- | --- | --- |
| Unit | Plan parser, Gate stop detection, gate path function, Wake message text | `test/*.test.ts` with fixtures |
| Unit | Gate: allows a matching `go` record, refuses a stale hash, a wrong session, an `ask` record | `~/.claude/hooks/plan-gate.test.mjs` |
| Integration | Send a Wake message to a throwaway `claude --bg` Session; check it goes busy and the transcript gets a `peer` record | `test/integration/` (manual run, costs tokens) |
| Manual | End to end in Warp with a throwaway Session, then with one real client Session | checklist in the PR |

## Boundaries

- **Always:** keep the gate failing open; write Decision records atomically; use `CONTEXT.md` terms;
  test against fixtures before a live Session.
- **Ask first:** any change to `~/.claude/settings.json` or `~/.claude/CLAUDE.md`; a new dependency
  outside the Tech Stack list; any test that sends a message to a client Session.
- **Never:** send keystrokes to Warp; let the gate accept a socket message as approval; post to
  ClickUp, Slack, or any outside service; store tokens from `~/.claude/sessions/*.key`.

## Success Criteria

1. With three Sessions open in Warp, one at a Gate stop, the app lists exactly that one under
   "Waiting for you" within 5 s of the turn end.
2. The Decision card shows the Risks, Open questions, and Recommendations of a fixed-format plan,
   and the full plan renders with tables.
3. **Go** writes a Decision record, the gate then allows the next Edit in that Session, and the
   Session goes `busy` within 10 s. Nothing is typed in Warp.
4. After **Go**, a rewrite of the plan blocks edits again until a new Decision.
5. A Session at a Gate stop shows as idle to BlackFlare for the whole wait.
6. A `Write` or `Edit` by Claude to `~/.claude-center/` is refused.
7. **Modify** text reaches the Session; Claude revises the plan and the Session is a Gate stop again.

## Risks

- [high] The socket protocol is not documented. A Claude Code update can change it. Mitigation: the
  integration test, and the **Copy go and open Warp** fallback.
- [medium] Claude may treat a peer Wake message with caution. Mitigation: the message points at the
  Decision record, and the `CLAUDE.md` line names those records as Jeremy's Decisions.
- [medium] The registry format (`~/.claude/sessions/*.json`) is internal. Mitigation: parse
  defensively; an unknown shape hides the Session and logs it.
- [low] Bash deny patterns are easy to bypass. Accepted: the threat is accident, not attack.

## Decisions (were open questions, approved 2026-12-09)

1. **Tech stack.** Decided: Electron + React + TypeScript (above), because every line is in a
   language you review as a peer, and Node gives the socket and file watching for free. Other choice:
   SwiftUI with a WebView for the plan: smaller and more native, but Swift code.
2. **`/work-list` step gos** (dev migrate, prod migrate, merge). The interview assumed they use the
   same card, but they are chat turns, not Gate plans, so the app cannot detect them. Decided:
   v1 covers Gate stops only. Later, `/work-list` writes each step go as a small Gate plan in the
   fixed format, and the app shows it with no change.
3. **Menu bar or window.** Decided: a normal window with a Dock badge. A menu bar list can come
   later.

## Out of Scope

Hosting terminals. Tool-permission prompts. Phone or remote access. Notifications. Signed Decision
records. Sessions on other machines.
