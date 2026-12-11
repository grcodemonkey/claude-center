# Spec: Claude Center

Status: approved 2026-12-09 · redesigned as Card Deck 2026-12-10 · Terms: see `../CONTEXT.md`
Interview, mockups, and spike log: https://claude.ai/artifact/TC5z1aFUwvzdxxaZ1rjTsT

## Objective

Claude Center is a macOS app for one user (Jeremy). It shows every **Card** that waits for him,
across all Sessions, and lets him answer each one with one key, faster than typing in Warp.

Why Card Deck (2026-12-10): v1 showed one Session at a time and copied its last message, so it added
nothing to Warp. The decisions that cost Jeremy time are /work-list plan and report cards and Gate
plans. Many wait at once, but Warp shows one card per message, older cards scroll away, and each
answer is a typed command (`go CLIENTS-34643 opus`). Two independent design reviews (Fable, Opus)
proposed this design; Jeremy adopted it the same day.

User stories:

- As Jeremy, I see every waiting Card of every Session at once, grouped by Session, with its full content, including Cards that scrolled away in Warp.
- As Jeremy, I answer a Plan card with one key: go, go with opus, go manual, revise with a note, or skip. I can select many Plan cards and go them with one key.
- As Jeremy, I answer a Report card with one key: post, or post with edits, or fix the PR with a note.
- As Jeremy, I answer a Gate card with **Go with recommendations** (one key), with Overrides, or with Modify or Ask.
- As Jeremy, I answer a Block card line by line; the Card sends when each line has an answer.
- As Jeremy, I open the Context tail of any Card with one key, when the Card alone is not enough.

Design constraints (do not reopen):

| Constraint | Reason |
| --- | --- |
| Sessions stay in Warp. The app sends no keystrokes. | Warp has no send-text API. |
| A waiting Session ends its turn and stays idle. No blocking tool call. | BlackFlare must see it as idle (Mac can sleep, "waiting" banner fires). |
| Delivery goes through the Inbox socket. | Spike: an idle Session starts a new turn from a socket message. |
| Approval goes through a Decision record, never through the Wake message alone. | Socket messages are `origin.kind: "peer"`; the gate and the skill count only typed human turns. |
| Protection is against accidental self-approval only. No signing. | Jeremy chose the simple option. |
| The unit is the Card. Each Card sends on its own, at once. | Work-list cards are independent; one hard card must not hold back the others. |
| Work-list Cards come from files, not from the transcript. | The files hold the full card, and they do not scroll away. |
| Extraction (an LLM that finds decisions in prose) is deferred. | Measure first how often Claude leaves out the Decisions block. |

## Spike results

Claude Code 2.1.341, 2026-12-10, a throwaway `claude --bg` Session (Haiku) in a trusted empty folder:

| Session state when the Wake message arrives | Registry `status` | Result |
| --- | --- | --- |
| Turn ended | `idle` | A new turn starts at once; the transcript gets a `user` record with `origin.kind: "peer"`. |
| Turn ended, a background shell task still runs | `shell` | Same as `idle`: a new turn starts at once. |
| Foreground tool call runs | `busy` | The message is queued (`queue-operation` `enqueue`). At the next tool boundary it goes to the model as a `queued_command` attachment inside the running turn. No new turn, no `peer` record. In the test the model saw it but did not act on it. |

Rule from this: the app sends a Wake message only when the Session is `idle` or `shell`. While it is
`busy`, the app writes the Decision record at once and holds the Wake message until the status leaves
`busy`. The Card shows "Waiting for the Session to finish its step".

## System parts

| Module id | Lives in | Responsibility | Depends on |
| --- | --- | --- | --- |
| `plan-format` | `~/.claude/CLAUDE.md` plan rules | Fixed sections in every Gate plan | — |
| `decisions-block` | `~/.claude/CLAUDE.md` | Fixed `## Open decisions` block at the end of a waiting turn | — |
| `work-list-contract` | `~/.claude/skills/work-list/` | `Session:` header, `<ID>-report.md`, accepts Decision records | — |
| `decision-record` | `~/.claude/hooks/`, `~/.claude/settings.json` | Gate and skill accept a matching record; Claude may not write records | — |
| `session-reader` | `claude-center/src/main/` | Find Sessions, Gate stops, Turn ends | `plan-format`, `decisions-block` |
| `work-list-reader` | `claude-center/src/main/` | Find Work lists, Plan cards, Report cards; link them to Sessions | `work-list-contract` |
| `decision-sender` | `claude-center/src/main/` | Write Decision records, compose and send (or hold) Wake messages | `decision-record` |
| `inbox-ui` | `claude-center/src/renderer/` | Card Deck, keys, Context tail, plan view | all readers, `decision-sender` |

Build order (each one a GitHub issue): `work-list-card-reader` → `card-record-and-send` →
`work-list-skill-changes` → `card-deck-ui` → `report-cards`.

### Cards

| Card type | Found when | Content from | Card id |
| --- | --- | --- | --- |
| Plan card | `state.md` row Phase is exactly `planned` and `<Plan>` file exists | `<ID>[-revN]-plan.md` (the newest revision) | `plan:<list>:<ID>:<plan sha256>` |
| Report card | Phase is exactly `reported` and `<ID>-report.md` exists | `<ID>-report.md` | `report:<list>:<ID>:<report sha256>` |
| Gate card | Gate stop (`session-reader` rule 4) | the Gate plan | `gate:<sessionId>:<plan sha256>` |
| Block card | Turn end (`session-reader` rule 5) | the Decisions block | `block:<sessionId>:<message uuid>` |

A Card id changes when its file changes, so a rewritten plan is a new Card and needs a new Decision.
Answer drafts are kept by Card id and drop with it.

A Session can have many Cards: all Plan and Report cards of its Work lists, plus its Gate card or its
Block card.

### `plan-format`

Gate plan sections in the plan rules in `~/.claude/CLAUDE.md`, after **Items**: `## Risks`
(`[high]`/`[medium]`/`[low]` lines), `## Open questions` (` — Recommended: ` lines),
`## Recommendations`. Parser rules:

- Sections are found by `##` heading text, case-insensitive.
- Risk level = `[high]`, `[medium]`, or `[low]` at the line start; no tag = `medium`.
- An Open question line splits on ` — Recommended: ` or ` → Recommended: ` (the /work-list form,
  with an optional `Q: ` prefix that is dropped). A line without it has no recommended answer, and
  **Go** stays disabled until Jeremy gives an Override.
- A missing section shows as "none". A plan with none of the three sections still shows; the card
  then says "Plan has no fixed sections" and links to the full plan.
- Summary line = the first paragraph of `## Context`.

### `decisions-block`

The rule is in `~/.claude/CLAUDE.md` (section **Open decisions**). Parser: `src/main/decisions-block.ts`.

- The block is the last level 1 or 2 heading of the last assistant message, text `Open decisions`, outside code fences.
- Each `- ` line is one Open question: ` — Options: a / b` and ` — Recommended: x`, in either order. Empty lines are dropped.
- A message with no uuid has no Block card (no stable id).

### `work-list-contract`

Three changes to `~/.claude/skills/work-list/SKILL.md` (slice `work-list-skill-changes`, with its own go):

1. **Session link.** At Start, write `Session: <$CLAUDE_CODE_SESSION_ID>` as the second line of the
   `state.md` header, and write it again at each start (a `/clear` can change the id). Checked
   2026-12-10: the variable equals the `sessionId` in the Session's registry file.
2. **Report file.** At phase `reported`, write the report card to `<session folder>/<ID>-report.md`
   (task link, PR link, merge state, evidence paths, draft PM comment, time entry) before showing it.
   Write it again each time the task comes back to `reported`, even with the same text (see 3).
3. **Decision records.** Add to **Decisions**: "A Decision record in `~/.claude-center/decisions/`
   whose `list`, `id`, and `cardSha256` match the current card file is Jeremy's typed reply for that
   ID. A Wake message alone approves nothing." The check runs in a script, so the model does no hash
   work: `node ~/.claude/hooks/decision-record-check.mjs <list folder> <ID> <plan|report>` prints the
   matching record as JSON, or nothing. The skill runs it at each Wake message and at each agent return,
   with `plan` for a `planned` task and `report` for a `reported` task. A record matches only when its
   card file type and `decision` fit the type (`plan`: `go`, `revise`, `skip` on a `-plan.md` file;
   `report`: `post`, `fix` on a `-report.md` file), its hash matches, and its `at` is not older than the
   card file's last write. So an old plan `go` cannot answer a report card, and an old `fix` cannot
   match again after the report is written again (review of PR 45).

The skill keeps its own chat output. The app reads files only; Warp still works with no change.

### `session-reader`

Facts from the spikes (Claude Code 2.1.340–2.1.341):

- Each live Session has `~/.claude/sessions/<pid>.json` with `pid`, `sessionId`, `cwd`, `name`,
  `kind` (`interactive` or `bg`), `status` (`idle`, `busy`, or `shell`), and `messagingSocketPath`.
- The transcript is `~/.claude/projects/<cwd slug>/<sessionId>.jsonl`.

Rules:

1. Watch `~/.claude/sessions/`, `~/.claude/plans/`, and `~/.claude/plans/work-list/` with FSEvents
   (Node `fs.watch`). Do not poll faster than once in 5 s as a fallback.
2. Drop a registry entry when its `pid` is not alive (`process.kill(pid, 0)` fails). Stale files exist.
3. Gate plan path = the gate's own rule: strip `/.claude/worktrees/<name>` from `cwd`, then
   `~/.claude/plans/gate-<cwd without leading "/", "/" → "-">.md`. Shared with the gate (parity test).
4. A Session is a **Gate stop** when all are true: `status` is `idle`; its Gate plan exists; the plan
   file is newer than the last typed human turn; no `go` Decision record matches the current plan hash.
5. A Session is a **Turn end** when it is `idle` or `shell`, is not a Gate stop, and its last assistant
   message has a Decisions block with at least one line.
6. Session label = the client name. Use `name` from the registry; fall back to the last folder of `cwd`.

### `work-list-reader`

1. Each folder in `~/.claude/plans/work-list/` with a `state.md` is a Work list. Read the header line
   `Session: <id>` and the first Markdown table.
2. Columns are found by header text (`ID`, `Task`, `Phase`, `Plan`, `Model`), not by position.
3. Only a Phase that is exactly `planned` or `reported` can make a Card. Real files have many other
   values (`build(ready11-15)`, `done(onhold:Rob)`); they make no Card.
4. A Plan card needs its Plan file to exist in the folder. Read the newest `<ID>-revN-plan.md` when one
   exists. Parse `# <ID> — <task name>`, the task URL, and the sections of the plan template (Approach,
   Changes, Evidence, Route, Build model, Size, Risks, Open questions).
5. A Work list with no `Session:` line, or whose Session is not live, shows its Cards under
   "No live Session". Those Cards offer only **Copy reply** (the grammar line to the clipboard) and
   **Open Warp**.
6. Two Work lists can link to one Session; show the Cards of both.

### `decision-record`

Directory: `~/.claude-center/decisions/` (outside `~/.claude`, so the gate's `PLAN_DIR` allow rule
does not cover it). One file per Decision, written atomically (temp file + rename).

Gate record (no `kind`, as today; file `<sessionId>-<epoch ms>.json`):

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

Work-list record (file `wl-<list>-<ID>-<epoch ms>.json`):

```json
{
  "kind": "work-list",
  "sessionId": "00000000-0000-4000-8000-000000000000",
  "list": "/Users/<you>/.claude/plans/work-list/<list>",
  "id": "CLIENTS-101",
  "cardPath": "/Users/<you>/.claude/plans/work-list/<list>/CLIENTS-101-plan.md",
  "cardSha256": "<hash of the card file at decision time>",
  "decision": "go",
  "model": "opus",
  "route": null,
  "answers": [{ "question": "Close PR 19 first?", "answer": "yes" }],
  "text": null,
  "images": [],
  "at": "2026-12-10T15:04:05.000Z"
}
```

`decision` is `go`, `revise`, `skip`, `post`, or `fix`. A record is written for every Plan and Report
card Decision, so the skill can trust each one. `answers` holds every Open question answer, including
the accepted recommended ones.

Block record (file `block-<sessionId>-<epoch ms>.json`), written for every Block card send, before the
Wake message; deleted again when the Session is not reachable:

```json
{
  "kind": "block",
  "sessionId": "00000000-0000-4000-8000-000000000000",
  "cardId": "block:<sessionId>:<message uuid>",
  "lines": [{ "question": "Close PR 19 first?", "answer": "yes" }],
  "images": [],
  "at": "2026-12-10T15:04:05.000Z"
}
```

`node ~/.claude/hooks/decision-record-check.mjs block <sessionId>` prints the newest block record whose
message is in the Session's transcript after its last typed human turn, and that was made after that
message. A rule in `~/.claude/CLAUDE.md` tells the Session to run it, compare the questions with its last
Decisions block, and only then treat the answers as typed. The plan gate does not read block records.

Gate rule (`plan-gate.mjs`, unchanged): allow when a record without `kind` has `decision: "go"`, the
same `sessionId`, the same `planPath`, and a `planSha256` equal to the hash of the plan file now.

Write protection (accidental only), in `~/.claude/settings.json` `permissions.deny`:
`Edit(~/.claude-center/**)` and `Bash(*claude-center/decisions*)`. `~/.claude/CLAUDE.md` says: "Never
create, edit, or delete files in `~/.claude-center/`."

Attachments: `~/.claude-center/attachments/<sessionId>-<epoch ms>-<n>.<png|jpg>` (dir 0700, files 0600).
PNG or JPEG by magic bytes, 5 MB at most, 5 images at most per send. Deleted after 7 days.

### `decision-sender`

On a Decision for one Card (or one multi-select go):

1. Main checks that each Card id is still current (same file hash or message uuid). A stale Card is
   refused: "The card changed. Check it again."
2. Write the Decision record(s).
3. If the Session is `idle` or `shell`, send the Wake message now. If it is `busy`, hold it in memory
   and send it when the status leaves `busy` (see **Spike results**). A held message is dropped when
   the Card goes away; the record stays, and the skill finds it at its next step.
4. Connect to `messagingSocketPath`, send one line
   `{"type":"user","message":{"role":"user","content":"<Wake message>"}}\n`, then close.
5. Mark the Card "sent". It leaves the deck when its source changes (Phase leaves `planned` or
   `reported`, the Gate plan is approved or rewritten, the Session leaves the Turn end).
6. If the connect fails, keep the record, show "Session not reachable", and offer **Copy reply and
   open Warp**.

Wake message text. The first line is the skill's own reply grammar, so a reader of the transcript
sees what Jeremy decided:

| Card | First line |
| --- | --- |
| Plan card | `go CLIENTS-101` · `go CLIENTS-101 opus` · `go CLIENTS-101 manual` · `revise CLIENTS-101: <note>` · `skip CLIENTS-101` · many: `go CLIENTS-101, CLIENTS-103` |
| Report card | `post CLIENTS-101` · `post CLIENTS-101: <edits>` · `fix PR CLIENTS-101: <note>` |
| Gate card | `Claude Center: Decision record <path> holds Jeremy's go for <planPath>. Read it, apply any overrides, and continue the plan.` (Modify and Ask as in v1) |
| Block card | `Claude Center: Jeremy answered your open decisions.` then one numbered line per Open question, then `Decision record: <path>` |

Plan and Report card lines end with: ` — Claude Center: Decision record <path>.` Open question
answers follow on numbered lines. With images: `It has N image(s) from Jeremy: <paths>. Read each one.`

### `inbox-ui`

- Window: the **Card Deck** on the left (Cards grouped by Session, oldest Card first; a header per
  Session with its label and "waiting N min"), the selected Card on the right. "Working" lists Sessions
  with no Card, one line each.
- Plan card view: title, task link, Approach, Route, Build model, Size, Risks, Open questions (each
  with Accepted / Overridden), **Open full plan**.
- Keys, Plan card: **G** go (route and model from the card) · **O** go opus · **M** go manual ·
  **R** revise (text box) · **X** skip. Space toggles a Card in a multi-select; **G** on a selection
  sends one `go A, B` line per Session.
- Keys, Report card: **P** post · **E** post with edits (text box) · **F** fix PR (text box).
- Keys, Gate card: **⌘⏎** Go with recommendations (reads **Go with N overrides** when there are
  Overrides) · **⌘⇧M** Modify · **⌘⇧A** Ask.
- Keys, Block card: per line **⏎** accept, **⌘1…⌘9** option, **⌘⇧O** Override; the Card sends when
  every line has an answer.
- All Cards: **↑/↓** move, **L** Context tail (all assistant text since the last typed turn, also a Context button), **⌘⇧P** full
  plan or card file, **Esc** closes a text box.
- Text boxes take pasted PNG and JPEG images (chips with thumbnail and remove button).
- No notifications (BlackFlare sends them). App badge = the number of Cards not yet sent.

## Tech Stack

Electron + React + TypeScript (Jeremy reviews every line as a peer). `electron-vite`,
`electron-builder` for a local `.app`. React 19, `react-markdown` + `remark-gfm`. Node built-ins only
in main: `net`, `fs.watch`, `crypto`. Vitest.

## Commands

```
Install: npm install
Dev:     npm run dev
Test:    npm test
Lint:    npm run lint
Capture: npm run capture           # fixture HOME, keyboard walk, screenshots
Build:   npm run build && npm run package   # makes dist/mac-arm64/Claude Center.app
Live:    npm run test:integration  # throwaway claude --bg Session; costs tokens
```

## Project Structure

```
claude-center/
  CONTEXT.md            → ubiquitous language
  docs/spec.md          → this spec
  src/main/             → session-reader, work-list-reader, decision-sender (Node, no UI)
  src/preload/          → typed bridge, the only API the renderer sees
  src/renderer/         → inbox-ui (React)
  test/                 → Vitest unit tests; fixtures/ holds plans, state files, cards, registry files
```

The gate and skill files stay in `~/.claude/`; they are not in this repo.

## Code Style

- Names come from `CONTEXT.md`. Pure functions for parsing, detection, and Wake message text; I/O at the edges.
- The renderer has no Node access. The preload exposes a small typed API.

## Testing Strategy

| Level | What | Where |
| --- | --- | --- |
| Unit | Gate plan, Decisions block, `state.md`, and plan card parsers; Card ids; Gate stop and Turn end; Wake message text per Card type | `test/*.test.ts` with fixtures (copies of real `state.md` files with names changed) |
| Unit | Gate: allows a matching `go` record, refuses a stale hash, a wrong session, a work-list record | `~/.claude/hooks/plan-gate.test.mjs` |
| Unit | `decision-record-check.mjs`: match, stale hash, wrong ID, no record, card type, record older than the card file | `~/.claude/hooks/` |
| Integration | Wake message to an idle, a `shell`, and a busy throwaway Session | `test/integration/` (manual run, costs tokens) |
| Manual | A real /work-list run: go two Plan cards from the app, one with opus; skip one | checklist in the PR |

## Boundaries

- **Always:** keep the gate failing open; write Decision records atomically; use `CONTEXT.md` terms;
  test against fixtures before a live Session.
- **Ask first:** any change to `~/.claude/settings.json`, `~/.claude/CLAUDE.md`, or
  `~/.claude/skills/work-list/`; a new dependency outside the Tech Stack list; any test that sends a
  message to a client Session.
- **Never:** send keystrokes to Warp; let the gate or the skill accept a Wake message alone as approval;
  post to ClickUp, Slack, or any outside service; store tokens from `~/.claude/sessions/*.key`.

## Success Criteria

1. A /work-list Session with three `planned` tasks shows three Plan cards under that Session within
   5 s, with Approach, Route, Build model, Risks, and Open questions, also after Warp scrolled them away.
2. **G** on a Plan card writes a work-list Decision record and sends `go <ID> — Claude Center: Decision
   record <path>.`; the skill accepts it, and the task moves to `approved`. Nothing is typed in Warp.
3. **O**, **M**, **R**, **X** send the matching grammar line; a multi-select **G** sends one line.
4. A Wake message to a `busy` Session is held and sent when the Session leaves `busy`.
5. A rewritten plan file gives a new Card; a Decision for the old Card is refused as stale.
6. A Gate stop shows one Gate card; **⌘⏎** approves it with the recommended answers, and the gate then
   allows the next Edit.
7. A Turn end with a Decisions block shows one Block card; it sends when every line has an answer.
8. A Work list with no live Session shows its Cards with **Copy reply** only.
9. A `Write` or `Edit` by Claude to `~/.claude-center/` is refused.

## Risks

- [high] The socket protocol is not documented. A Claude Code update can change it. Mitigation: the
  integration test, and **Copy reply and open Warp**.
- [medium] The skill trusts a Decision record only because its text says so; no hook enforces it.
  Accepted: the threat is accident, as for the gate.
- [medium] `state.md` is written by the model and drifts. Mitigation: exact Phase match, columns by
  header, fixtures from real files; other rows make no Card.
- [medium] A `/clear` changes the session id, and the `Session:` line is stale until the next start.
  Mitigation: the skill writes it at each start; a stale link shows the Cards under "No live Session".
- [medium] The registry format and its `status` values are internal (`shell` appeared in 2.1.341).
  Mitigation: parse defensively; an unknown status counts as `busy` (hold, do not send).
- [low] Bash deny patterns are easy to bypass. Accepted: the threat is accident, not attack.

## Decisions

Approved 2026-12-09:

1. **Tech stack.** Electron + React + TypeScript.
2. **Menu bar or window.** A normal window with a Dock badge.

Approved 2026-12-10 (Card Deck; replaces the "Open decisions" redesign of the same day):

3. **Unit = typed Card**: Plan, Report, Gate, Block. Grouped by Session.
4. **Work-list Cards from files.** `state.md` + card files; no transcript parse for them.
5. **Each Card sends at once.** No batch per Session; a Block card is its own batch.
6. **Decision record with `kind`.** Covers work-list Decisions; the gate keeps its record shape.
7. **Skill changes, with their own go:** `Session:` header, `<ID>-report.md`, accept records.
8. **Gate plan = one Gate card**, one-key Go with recommendations (the split into n+1 decisions, #27, is dropped).
9. **Context tail one key away** on every Card.
10. **Extraction deferred.** Reopen only if the Decisions block is often missing.
11. **Hold while busy.** From the spike: a busy Session folds a socket message into the running turn.

## Out of Scope

Hosting terminals. Tool-permission prompts. AskUserQuestion prompts (a pending tool call). Phone or
remote access. Notifications. Signed Decision records. Sessions on other machines. Extraction.
