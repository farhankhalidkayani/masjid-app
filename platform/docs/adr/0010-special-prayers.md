# 0010 Special prayers on date ranges

**Status:** accepted 2026-11-19

**Decision:**
- `special_events`: kind (`eid_fitr`, `eid_adha`, `taraweeh`, `tahajjud`, `other`), a public title (<= 100), an inclusive date range, a masjid-local time, an optional note (<= 200). Constraints: end not before start, range at most 45 days (a Ramadan plus slack), at most 30 events per masjid (trigger), composite FK so `org_id` cannot disagree with the masjid. Editors: owner, admin, content (same as prayer times and Jumu'ah).
- `dayView` adds `special` for the events whose range covers the masjid's calendar day (string date comparison, inclusive at both ends), earliest time first. Every channel gets it from there: the member API, the public API, the widget ("Special prayers today"), and the signage player (a row per event and a countdown "Taraweeh in 00:10"; kept in the 7-day offline copy; the table text scales with the row count).
- API: `GET/PUT /v1/masjids/:id/special` (PUT replaces the whole list atomically; `masjid.times.write`; real calendar dates, order and the 45-day limit are validated before the database sees them, and the database enforces them again). `setSpecial` refuses up front when the caller cannot write.
- Admin editor: add/remove up to 30, type menu (renames the event only while it still has the previous type's default name), date inputs that cannot form an impossible range, in en/ar/ur.
- `public_masjid()` returns events ending from yesterday onwards (a day of slack so no time zone can lose one) and the day view filters exactly.

**Tests (mutation-verified):** inclusive range edges, month/year crossings, overlap ordering and immutability; repository semantics and every database constraint; API validation and roles; widget and signage rendering including offline and XSS; UI behaviour in three languages; a real-stack journey step. A worst-case screen (Friday with two khutbah slots and two special prayers) was checked in headless Chrome.

**Limits:** dates are entered manually (no Hijri date picker and no automatic Ramadan/Eid dates, because moon-sighting differs by community); no recurring weekly events; no per-event iqamah; one time per event (a range repeats the same time each day); at most 30 events.
