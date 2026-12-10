# Claude Center — Ubiquitous Language

Use these terms in code, specs, commits, and chat. Do not use the synonyms in the "Not" column.

| Term | Meaning | Not |
| --- | --- | --- |
| **Session** | One live Claude Code process. Claude Code lists it in `~/.claude/sessions/<pid>.json`. Usually one Session per client, in a Warp tab. | agent, tab, terminal |
| **Gate plan** | The plan file that the plan gate checks: `~/.claude/plans/gate-<cwd slug>.md`. | spec, task |
| **Gate stop** | A Session that is idle while its Gate plan is newer than its last typed human turn, and has no `go` Decision record for the plan. | prompt, pause |
| **Turn end** | A Session that is idle, is not a Gate stop, and whose last assistant message has at least one Open decision. An idle Session with no Open decision is not a Turn end; it shows under Working. | idle, done, finished |
| **Open decision** | One choice that waits for Jeremy. It has a question, a recommended answer, and optional options. A Session has 0..n Open decisions. Sources: each Open question of a Gate stop, the Gate approval of a Gate stop, each line of a Decisions block, and each result of Extraction. | item, task, prompt |
| **Gate approval** | The Open decision that approves a whole Gate plan. Its answers are **Go** and **Modify**. It shows the Risks and links to the full plan. | plan decision |
| **Decisions block** | The fixed `## Open decisions` section at the end of an assistant message that waits for Jeremy. One line for each Open decision. | questions list |
| **Extraction** | The fallback that asks an LLM to find the Open decisions in a Turn end that has no Decisions block. Its Open decisions are marked "extracted". | parsing, summary |
| **Answer** | Jeremy's answer to one Open decision: the recommended answer, an option, his own words (an **Override**), an **Ask** (a question back, in place of an answer), or **Let Claude decide**. The app keeps Answers as drafts until the Session has no Open decision without one. | reply, response |
| **Decision list** | The app inbox: the Open decisions of every Session, grouped by Session. | dashboard, queue |
| **Decision card** | The detail view of one selected Open decision. | dialog, popup |
| **Open question** | A question in the Gate plan that has a recommended answer. Each one becomes an Open decision. | issue, TODO |
| **Override** | Jeremy's own answer to one Open decision, in place of the recommended answer. | edit, change |
| **Decision** | Jeremy's answer to a Gate approval: `go` or `modify`. (`ask` is kept for old records.) | response, reply |
| **Decision record** | A JSON file that the app writes for each Decision, in a directory that Claude must not write to. The gate reads it. | token, flag file |
| **Inbox socket** | The Unix socket of a Session (`messagingSocketPath`). The app sends a Wake message to it. | channel, pipe |
| **Wake message** | The one-line message that the app sends through the Inbox socket. It starts a new turn. It holds all the Answers for one Session, and points Claude at the Decision record when there is a Gate approval. | prompt, command |
| **Attachment** | An image that Jeremy pastes into an Override or Modify text box. The app saves it in `~/.claude-center/attachments/`; the Wake message lists its path. | upload, screenshot file |
