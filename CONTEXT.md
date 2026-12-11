# Claude Center — Ubiquitous Language

Use these terms in code, specs, commits, and chat. Do not use the synonyms in the "Not" column.

| Term | Meaning | Not |
| --- | --- | --- |
| **Session** | One live Claude Code process. Claude Code lists it in `~/.claude/sessions/<pid>.json`. Usually one Session per client, in a Warp tab. | agent, tab, terminal |
| **Card** | One thing that waits for Jeremy's answer, with its content and its actions. The inbox lists Cards, grouped by Session. A Card has one Card type. | item, task, decision |
| **Card type** | What a Card is, and so which keys and Wake message it gets: **Plan card**, **Report card**, **Gate card**, or **Block card**. | kind, category |
| **Plan card** | A /work-list task whose `state.md` row is `planned` and whose `<ID>-plan.md` exists. Actions: go, go with a model, go manual, revise, skip. | work item |
| **Report card** | A /work-list task whose `state.md` row is `reported` and whose `<ID>-report.md` exists. Actions: post, post with edits, fix PR. | summary |
| **Gate card** | The Card of a Gate stop: the Gate plan with its Risks, Open questions, and Recommendations. Actions: Go, Modify, Ask. | plan decision |
| **Block card** | The Card of a Turn end: the lines of its Decisions block. | prose card |
| **Work list** | One /work-list run: a folder `~/.claude/plans/work-list/<list>/` with `state.md`. Its header line `Session: <id>` links it to a Session. | queue, loop |
| **Gate plan** | The plan file that the plan gate checks: `~/.claude/plans/gate-<cwd slug>.md`. | spec, task |
| **Gate stop** | A Session that is idle while its Gate plan is newer than its last typed human turn, and has no `go` Decision record for the plan. | prompt, pause |
| **Turn end** | A Session that is idle, is not a Gate stop, and whose last assistant message ends with a Decisions block. | idle, done, finished |
| **Decisions block** | The fixed `## Open decisions` section at the end of an assistant message that waits for Jeremy. One line for each Open question. | questions list |
| **Open question** | A question inside a Card that has a recommended answer: in a Gate plan, a Plan card, or a Decisions block. | issue, TODO |
| **Override** | Jeremy's own answer to one Open question, in place of the recommended answer. | edit, change |
| **Decision** | Jeremy's answer to one Card, such as `go`, `modify`, `revise`, `skip`, or `post`. | response, reply |
| **Decision record** | A JSON file that the app writes for each Decision that approves something, in a directory that Claude must not write to. The plan gate, the /work-list skill, and a Session that gets Block card answers read it. | token, flag file |
| **Inbox socket** | The Unix socket of a Session (`messagingSocketPath`). The app sends a Wake message to it. | channel, pipe |
| **Wake message** | The one-line message that the app sends through the Inbox socket. It holds the Decision as the skill's own reply line (for example `go CLIENTS-101 opus`) and the path of its Decision record. | prompt, command |
| **Context tail** | All assistant text of a Session since Jeremy's last typed turn (a Wake message is not typed), oldest first; the end is kept when it is long. One key (L) or the Context button away on each Card. | transcript view |
| **Attachment** | An image that Jeremy pastes into an Override, Ask, Modify, or Revise text box. The app saves it in `~/.claude-center/attachments/`; the Wake message lists its path. | upload, screenshot file |
