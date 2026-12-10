// No Node imports: main (the stale check) and the renderer (the deck key) use the same id.
/** The Card id of a Turn end's Decisions block: `block:` + the line ids without the line number (`<sessionId>:<message uuid>`). */
export const blockCardId = (decisions: { id: string }[]): string | null => (decisions[0] ? `block:${decisions[0].id.replace(/:\d+$/, "")}` : null);
