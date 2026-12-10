# Fix the booking calendar time zone

## Context
Bookings made after 7 PM show on the next day.

## Approach
Store times in UTC and convert in the browser.

## Items
- `utc-bookings`: store and show times correctly
