# Staff admin login by email link

## Context
Staff share one admin password today. Each staff member should sign in with a one-time link sent to their own
email, so we can remove the shared password and see who changed what.

## Approach
Add a magic-link sign-in to the admin area. The link is valid once, for 15 minutes.

| Step | Where | Change |
| --- | --- | --- |
| Request link | `/admin/login` | Email field, rate limit 5 per hour |
| Send email | `LoginLinkService` | Signed token, 15 min expiry |
| Sign in | `/admin/login/callback` | Mark token used, start session |

Reference: [OWASP session guide](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
Tokens look like `<sessionId>.<hmac>`.

## Items
- `login-link-request`: email form and rate limit
- `login-link-callback`: token check and session start

## Risks
- [high] A forwarded email lets another person sign in until the link expires.
- [low] Some staff mail filters delay the email by a few minutes.

## Open questions
- How long is a link valid? — Recommended: 15 minutes, as in the Approach.
- Do we keep the shared password as a fallback? — Recommended: no, remove it in the same release.

## Recommendations
- Log every sign-in with the staff email and IP address.
- Tell staff about the change one day before the release.
