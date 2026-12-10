# Spec: Claude Center

Status: approved 2026-12-09 · redesigned around Open decisions 2026-12-10 · Terms: see `../CONTEXT.md`
Interview, mockups, and spike log: https://claude.ai/artifact/TC5z1aFUwvzdxxaZ1rjTsT

## Objective

Claude Center is a macOS app for one user (Jeremy). It lists every **Open decision** across his
Sessions and lets him answer them without a visit to Warp. One Session can have many Open decisions.

Why the redesign (2026-12-10): v1 used the Session as its unit. A Turn end card showed only the last
assistant message and one text box: a copy of Warp with fewer ways to answer. Only Gate stops became
real choices. The app must show decisions, not prose.

User stories:

- As Jeremy, I see the Open decisions of every Session in one list, grouped by Session.
- As Jeremy, I answer one Open decision with one key: accept the recommended answer, pick an option,
  write an Override, Ask a question back, or Let Claude decide.
- As Jeremy, I answer the decisions of a Session in any order. When the last one has an Answer, the
  Session gets all the Answers in one Wake message and continues.
- As Jeremy, I see a Gate stop as its Open questions plus one Gate approval (Go / Modify), with the
  Risks and the full plan one key away.
- As Jeremy, I do not see the prose of a Session that has no Open decision.

Design constraints (decided in the interview, do not reopen):

| Constraint | Reason |
| --- | --- |
| Sessions stay in Warp. The app sends no keystrokes. | Warp has no send-text API. |
| A waiting Session ends its turn and stays idle. No blocking tool call. | BlackFlare must see it as idle (Mac can sleep, "waiting" banner fires). |
| Delivery goes through the Inbox socket. | Spike: an idle Session starts a new turn from a socket message. |
| The plan gate accepts a Decision record. | Socket messages are `origin.kind: "peer"`; the gate counts only `"human"`. |
| Protection is against accidental self-approval only. No signing. | Jeremy chose the simple option. |
| Gate plans and Decisions blocks use a fixed format. | The app must parse them without an LLM. |
| The unit of the inbox is the Open decision, not the Session. | Redesign 2026-12-10. |
| Answers go to a Session in one batch, when its last Open decision has an Answer. | Claude gets the full picture in one turn. |
| Extraction is a fallback only, for a Turn end with no Decisions block. | Tokens and trust: the fixed block is free and exact. |

## System parts

| Module id | Lives in | Responsibility | Depends on |
| --- | --- | --- | --- |
| `plan-format` | `~/.claude/CLAUDE.md` plan rules | Fixed sections in every Gate plan | — |
| `decisions-block` | `~/.claude/CLAUDE.md` | Fixed `## Open decisions` block at the end of a waiting turn | — |
| `decision-record` | `~/.claude/hooks/plan-gate.mjs`, `~/.claude/settings.json` | Gate accepts a `go` Decision record; Claude may not write records | — |
| `session-reader` | `claude-center/src/main/` | Find Sessions, detect Gate stops and Turn ends, build Open decisions | `plan-format`, `decisions-block` |
| `extraction` | `claude-center/src/main/` | Find Open decisions in a Turn end with no Decisions block | `session-reader` |
| `decision-sender` | `claude-center/src/main/` | Compose one Wake message from a batch of Answers; write Decision records | `decision-record` |
| `inbox-ui` | `claude-center/src/renderer/` | Decision list, Decision card, plan view, Answer drafts | `session-reader`, `decision-sender` |

Redesign build order (each one a GitHub issue): `decisions-block-parser` → `gate-plan-split` →
`batched-answers-wake` → `decision-list-ui` → `llm-extraction-fallback`. Jeremy applies the
`decisions-block` rule to `~/.claude/CLAUDE.md` before `decisions-block-parser` is tested live.

### `plan-format`

These sections are in the plan rules in `~/.claude/CLAUDE.md`, after **Items**:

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
- An Open question line splits on ` — Recommended: `. A line without it has no recommended answer;
  that Open decision needs an Override or an Ask.
- A missing section shows as "none". A plan with none of the three sections still shows; the Gate
  approval then says "Plan has no fixed sections" and links to the full plan.
- Summary line = the first paragraph of `## Context`.

### `decisions-block`

Proposed rule for `~/.claude/CLAUDE.md` (Jeremy applies it; see Boundaries):

> **Open decisions.** When you end a turn and wait for Jeremy to choose, end the message with a
> `## Open decisions` section. One line for each choice, in this form:
>
> ```markdown
> ## Open decisions
> - Close PR 19 before merge? — Options: yes / no — Recommended: yes
> - Which name goes on the invoice? — Recommended: Acme Corp
> ```
>
> Every line has ` — Recommended: ` (em dash, with spaces). ` — Options: ` is optional; separate
> options with ` / `. Put nothing after the block. If no choice waits for Jeremy, leave the block out.
> Claude Center reads this block. Answers come back in one message, one line per decision.

Parser rules:

- The block is the last `##` section of the last assistant message, found by heading text
  `Open decisions`, case-insensitive. A heading anywhere else in the message is ignored.
- Each `- ` line is one Open decision. Split on ` — Recommended: ` first, then on ` — Options: `.
- Options split on ` / ` and are trimmed. No options = free text with the recommended answer as default.
- A line without ` — Recommended: ` keeps its question; that Open decision needs an Override or an Ask.
- An empty block, or a block with no `- ` lines, counts as no block (Extraction may run).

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
5. A Session is a **Turn end** when it is idle, is not a Gate stop, and its last assistant message has
   at least one Open decision (from its Decisions block, or from Extraction when it has no block).
6. Any other Session shows under Working: busy, idle with no assistant message, or idle with no Open decision.
7. Session label = the client name. Use `name` from the registry; fall back to the last folder of `cwd`.

Open decisions of one Session, in this order:

| Source | Open decisions | Id |
| --- | --- | --- |
| Gate stop | one for each Open question, then the Gate approval | `<sessionId>:<planSha256>:q<n>`, `<sessionId>:<planSha256>:approval` |
| Turn end with a Decisions block | one for each block line | `<sessionId>:<message uuid>:<n>` |
| Turn end from Extraction | one for each result, marked `extracted` | `<sessionId>:<message uuid>:x<n>` |

The id is stable while the source does not change. When a plan or a message changes, the old ids go,
and their Answer drafts go with them.

### `extraction`

Runs only for an idle Session that is not a Gate stop, whose last assistant message has no
Decisions block. Runs once for each message uuid; the result is cached in memory.

- Engine: `claude -p` with `--model haiku`, `--output-format json`, `--json-schema <schema>`,
  `--no-session-persistence`, and `--setting-sources ""` (no user hooks, no plan gate). The message is
  sent on stdin. Timeout 30 s.
- **Verify before build:** that this run writes no `~/.claude/sessions/` entry and fires no user hooks.
  If it writes a registry entry, the session reader skips entries whose `pid` is a child of the app.
- Output schema: `{ decisions: [{ question, options?: string[], recommended?: string }] }`.
- While it runs, the Session shows under "Waiting for you" with "Finding decisions…".
- Zero results → the Session goes under Working.
- Error or timeout → the Session shows one Open decision, "Could not read the decisions", with the
  last message as markdown and an Ask box. This is the only place the app shows prose.

### `decision-record`

Directory: `~/.claude-center/decisions/` (outside `~/.claude`, so the gate's `PLAN_DIR` allow rule
does not cover it).

One file per Decision: `<sessionId>-<epoch ms>.json`. The app writes one only for a batch that has a
Gate approval.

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

`decision` is `go` or `modify` (`ask` stays valid for old records). `text` holds the Modify words.
`overrides` holds every Open question Answer that is not the recommended answer. `images` lists the
absolute paths of the Attachments (empty for a `go`; a `go` with images is refused).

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

The plan rules in `~/.claude/CLAUDE.md` say: "Never create, edit, or delete files in
`~/.claude-center/`. Read Decision records there; they are Jeremy's Decisions."

### `decision-sender`

Input: one batch = every Answer for one Session. The renderer sends it only when no Open decision of
that Session is without an Answer. Main checks this again against the Session's current Open
decisions; a batch for stale ids is refused ("The decisions changed. Check them again.").

On a batch:

1. If the batch has a Gate approval, write the Decision record (temp file + rename, so the gate never
   reads half a file).
2. Connect to `messagingSocketPath` and send one line:
   `{"type":"user","message":{"role":"user","content":"<Wake message>"}}\n`, then close.
   No auth line (optional on macOS). The socket sends no reply.
3. Mark the Session's Open decisions "sent". They leave the list when the Session's status time changes.
4. If the connect fails, keep the record and the drafts, show "Session not reachable", and offer
   **Copy answers and open Warp** (copies the Wake message text to the clipboard and activates Warp).

Wake message text (Claude reads it as a peer message, so it points at the record and does not ask
for trust). First line by batch kind:

- Gate approval `go`: `Claude Center: Decision record <path> holds Jeremy's go for <planPath>. Read it, apply the answers below, and continue the plan.`
- Gate approval `modify`: `Claude Center: Decision record <path> holds changes from Jeremy for <planPath>. Read it, revise the plan, and stop at the gate again.`
- No Gate approval: `Claude Center: Jeremy answered your open decisions.`

Then one line for each Open decision, in list order:

```
1. <question> → <answer>
2. <question> → Override: <text>
3. <question> → Ask: <text>  (answer this before you act on it)
4. <question> → Let Claude decide (your recommendation: <recommended>)
```

The recommended answer and a picked option both use form 1. With images, the message ends with:
`It has N image(s) from Jeremy: <path>, <path>. Read each one.` If any line is an Ask, the message
also ends with: `Answer the Ask lines, then end with a new Open decisions block.`

### `inbox-ui`

- Window: **Decision list** on the left, **Decision card** on the right.
- Decision list: "Waiting for you", then each Session with Open decisions as a group, oldest first.
  Each group header = Session label, "waiting N min", and "k of n answered". Each row = the question,
  its draft Answer (or the recommended answer, dimmed), and an `extracted` tag when it came from
  Extraction. "Working" lists the other Sessions as one line each, with no prose.
- Decision card (one Open decision):
  - Open question / Decisions block line: the question, the options as buttons, the recommended
    answer marked. Answers: **Accept** (⏎), option N (⌘1…⌘9), **Override** (⌘⇧O, text box),
    **Ask** (⌘⇧A, text box), **Let Claude decide** (⌘⇧D).
  - Gate approval: plan title, summary, Risks with a colored dot per level, Recommendations,
    **Open full plan** (⌘⇧P). Answers: **Go** (⌘⏎), **Modify** (⌘⇧M, text box).
- After an Answer, the selection moves to the next Open decision without an Answer in the same
  Session. When the Session's last Open decision has an Answer, the app sends the batch and shows
  "Sent N answers".
- Drafts: an Answer can be changed until its batch is sent. Drafts live in the renderer and drop when
  their Open decision id goes.
- Paste: the Override, Ask, and Modify text boxes take pasted PNG and JPEG images. Each shows as a chip
  with a thumbnail and a remove button. A refused paste (other type, over 5 MB, a 6th image in the
  batch) shows a line under the chips. Text is still required. The bytes go to main only on send.
- Full plan: rendered GitHub-flavored markdown, including tables, in its own pane.
- Keyboard: every action is reachable without the mouse; ↑/↓ move through Open decisions.
- No notifications (BlackFlare sends them). App badge = the count of Open decisions without an Answer.

## Tech Stack

Decided: Electron + React + TypeScript, so the whole app is in a language
Jeremy reviews as a peer.

- Electron (latest stable), `electron-vite` for build, `electron-builder` for a local `.app`.
- React 19, `react-markdown` + `remark-gfm` for plan rendering.
- Node built-ins only in the main process: `net` (Unix socket), `fs.watch`, `crypto`, `child_process`
  (Extraction runs the installed `claude` CLI).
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
  src/main/             → session-reader, extraction, decision-sender (Node, no UI)
  src/preload/          → typed bridge, the only API the renderer sees
  src/renderer/         → inbox-ui (React)
  test/                 → Vitest unit tests; fixtures/ holds sample plans, messages, and registry files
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

- Names come from `CONTEXT.md`. Pure functions for parsing, detection, and Wake message text; I/O at the edges.
- The renderer has no Node access. The preload exposes a small typed API.

## Testing Strategy

| Level | What | Where |
| --- | --- | --- |
| Unit | Plan parser, Decisions block parser, Gate stop and Turn end detection, Open decision ids, gate path function, batched Wake message text | `test/*.test.ts` with fixtures |
| Unit | Extraction: argument list, schema, output parse, timeout and error paths (fake `claude` binary) | `test/extraction.test.ts` |
| Unit | Gate: allows a matching `go` record, refuses a stale hash, a wrong session, an `ask` record | `~/.claude/hooks/plan-gate.test.mjs` |
| Integration | Send a Wake message to a throwaway `claude --bg` Session; check it goes busy and the transcript gets a `peer` record | `test/integration/` (manual run, costs tokens) |
| Integration | Run Extraction once on a fixture message; check no registry entry and no hook fired | `test/integration/` (manual run, costs tokens) |
| Manual | End to end in Warp with a throwaway Session, then with one real client Session | checklist in the PR |

## Boundaries

- **Always:** keep the gate failing open; write Decision records atomically; use `CONTEXT.md` terms;
  test against fixtures before a live Session.
- **Ask first:** any change to `~/.claude/settings.json` or `~/.claude/CLAUDE.md`; a new dependency
  outside the Tech Stack list; any test that sends a message to a client Session.
- **Never:** send keystrokes to Warp; let the gate accept a socket message as approval; post to
  ClickUp, Slack, or any outside service; store tokens from `~/.claude/sessions/*.key`; run
  Extraction on a Gate stop or on a message that has a Decisions block.

## Success Criteria

1. With three Sessions open in Warp, one ending a turn with a Decisions block of three lines, the app
   lists exactly those three Open decisions under that Session within 5 s of the turn end.
2. A Gate stop with two Open questions shows three Open decisions: the two questions and the Gate
   approval. The full plan renders with tables.
3. Jeremy answers the three Open decisions of a Session in any order, with the keyboard only. The app
   sends nothing until the third Answer, then sends one Wake message with three lines, and the
   Session goes `busy` within 10 s. Nothing is typed in Warp.
4. **Go** on a Gate approval writes a Decision record, and the gate then allows the next Edit in that Session.
5. After **Go**, a rewrite of the plan blocks edits again until a new Decision.
6. A Session that waits at a Gate stop or a Turn end shows as idle to BlackFlare for the whole wait.
7. A `Write` or `Edit` by Claude to `~/.claude-center/` is refused.
8. An idle Session whose last message has no Open decision shows only as one line under Working.
9. A Turn end with questions in prose and no Decisions block shows its Open decisions marked
   `extracted`, and Extraction leaves no Session in the list.
10. An Ask Answer reaches the Session; Claude answers it and ends with a new Decisions block.

## Risks

- [high] The socket protocol is not documented. A Claude Code update can change it. Mitigation: the
  integration test, and the **Copy answers and open Warp** fallback.
- [high] Claude forgets the Decisions block on some turns. Mitigation: Extraction.
- [medium] Claude may treat a peer Wake message with caution. Mitigation: the message points at the
  Decision record, and the `CLAUDE.md` line names those records as Jeremy's Decisions.
- [medium] The registry format (`~/.claude/sessions/*.json`) is internal. Mitigation: parse
  defensively; an unknown shape hides the Session and logs it.
- [medium] Extraction misses or invents a decision. Mitigation: the `extracted` tag, and Ask on every
  Open decision.
- [medium] `claude -p` may register itself as a Session or fire hooks. Mitigation: verify first (see
  `extraction`); skip child pids.
- [low] One hard Open decision holds back the batch. Mitigation: **Let Claude decide**.
- [low] Bash deny patterns are easy to bypass. Accepted: the threat is accident, not attack.

## Decisions

Approved 2026-12-09:

1. **Tech stack.** Electron + React + TypeScript, because every line is in a language Jeremy reviews
   as a peer, and Node gives the socket and file watching for free.
2. **`/work-list` step gos.** v1 covered Gate stops only. With the redesign, `/work-list` ends each
   step with a Decisions block, and the app shows it with no change.
3. **Menu bar or window.** A normal window with a Dock badge. A menu bar list can come later.

Approved 2026-12-10 (redesign):

4. **Unit = Open decision.** The inbox lists Open decisions, 0..n per Session, grouped by Session.
5. **Source = Decisions block, then Extraction.** The fixed block first; an LLM only when it is missing.
6. **Send when all are answered.** One Wake message per Session, with every Answer.
7. **Gate stops split.** Each Open question is an Open decision; the Gate approval is one more.
8. **Extraction engine.** `claude -p` with Haiku, no session persistence, no user settings. No API key.
9. **Let Claude decide.** An Answer that delegates one decision, so the batch can still go.
10. **No prose for Working.** An idle Session with no Open decision is one line under Working.
11. **Turn end Answers write no record.** Only a batch with a Gate approval writes a Decision record.
12. **Ask stays.** Every Open decision takes an Ask, so the app gives no fewer ways to answer than Warp.

## Out of Scope

Hosting terminals. Tool-permission prompts. AskUserQuestion prompts (a pending tool call, not a
Turn end). Phone or remote access. Notifications. Signed Decision records. Sessions on other machines.
