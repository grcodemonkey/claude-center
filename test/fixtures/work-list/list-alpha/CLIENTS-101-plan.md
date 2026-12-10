# CLIENTS-101 — Cart totals

[Cart totals](https://tasks.example.com/t/101)

## Approach
Sum line totals once, in the cart service.

## Changes
- `cart/totals.ts` — new `cartTotal(lines)`

## Evidence
No UI.

## Run
pnpm dev

## Tests
Add `totals.test.ts`.

## Route
code — small fix.

## Build model
sonnet — simple.

## Size
fits — one slice.

## Risks
- Rounding drifts by one cent.

## Open questions
- `rounding`: round per line or per cart? → Recommended: per cart.
- Q: Show tax apart? → Recommended: yes
- No answer yet here?
