# 0009 Iqamah as a rule: "N minutes after the adhan"

**Status:** accepted 2026-11-19

**Problem:** most masajid fix the iqamah relative to the adhan (Maghrib +5, Isha +15). A fixed `HH:mm` goes wrong within days as the calculated adhan moves, forcing daily edits.

**Decision:** `masjid_times.iqamah_offset` (0 to 180 minutes) next to the fixed `iqamah_time`; constraints: not both on one row, none for sunrise. `getTimesForMasjid` takes `iqamah: HH:mm | { after: N }` and computes `adhan + N minutes` on the real instant (so it is exact across midnight and daylight-saving changes, and follows an admin-set adhan too). The computed time is what every channel already shows (API, widget, signage, countdowns), so nothing downstream changed; the day view adds `iqamahAfter` so editors can tell a rule from a fixed time. Setting one kind replaces the other (`setTimes`); `null` clears. API: `iqamahAfter` is an integer 0..180 or `null`; sending both kinds or a sunrise rule is a 400. `public_masjid()` returns the offset.

**Admin form:** a "minutes after adhan" box beside each fixed iqamah time; typing in one clears the other. A rule's computed time is displayed but never copied into the fixed field (otherwise the next save would silently turn the rule into a fixed time), and saving an untouched rule sends nothing.

**Tests (mutation-verified):** exact N minutes in every season, follows admin adhan, midnight and DST edge cases, replace semantics and constraints in the database, API validation, form diff logic, UI behaviour, and a real-stack journey step.

**Limits:** one rule type only (no "N minutes after sunset" for Maghrib adhan itself, no rounding to the nearest 5 minutes as many masajid do, no per-season or per-date rules); rules are not tied to dates.
