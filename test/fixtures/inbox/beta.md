# Fix the calendar time zone

## Context
Events made after 7 PM show on the next day.

## Approach
Store times in UTC and convert in the browser.

## Items
- `utc-events`: store and show times correctly
