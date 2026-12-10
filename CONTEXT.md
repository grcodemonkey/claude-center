# Claude Center — Ubiquitous Language

Use these terms in code, specs, commits, and chat. Do not use the synonyms in the "Not" column.

| Term | Meaning | Not |
| --- | --- | --- |
| **Session** | One live Claude Code process. Claude Code lists it in `~/.claude/sessions/<pid>.json`. Usually one Session per client, in a Warp tab. | agent, tab, terminal |
| **Gate plan** | The plan file that the plan gate checks: `~/.claude/plans/gate-<cwd slug>.md`. | spec, task |
| **Gate stop** | A Session that is idle while its Gate plan is newer than its last typed human turn, and has no `go` Decision record for the plan. | prompt, pause |
| **Turn end** | A Session that is idle, is not a Gate stop, and has a last assistant message. The app shows it as "Your turn". | idle, done, finished |
| **Decision card** | The app view of one Gate stop: summary, Risks, Open questions, Recommendations, and the actions. | dialog, popup |
| **Open question** | A question in the Gate plan that has a recommended answer. | issue, TODO |
| **Override** | Jeremy's own answer to one Open question, in place of the recommended answer. | edit, change |
| **Decision** | Jeremy's answer to a Gate stop: `go`, `ask`, or `modify`. | response, reply |
| **Decision record** | A JSON file that the app writes for each Decision, in a directory that Claude must not write to. The gate reads it. | token, flag file |
| **Inbox socket** | The Unix socket of a Session (`messagingSocketPath`). The app sends a Wake message to it. | channel, pipe |
| **Wake message** | The one-line message that the app sends through the Inbox socket. It starts a new turn and points Claude at the Decision record, or holds Jeremy's Ask text for a Turn end. | prompt, command |
| **Attachment** | An image that Jeremy pastes into an Ask or Modify text box. The app saves it in `~/.claude-center/attachments/`; the Decision record lists its path. | upload, screenshot file |
