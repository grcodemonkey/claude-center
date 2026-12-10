/** Whole minutes from `since` to `now`; null when the registry gave no time. */
export function minutes(since: number | null, now: number): number | null {
  return since === null ? null : Math.max(0, Math.floor((now - since) / 60000));
}
