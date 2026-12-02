# 0008 Announcements and the signage player

**Status:** accepted 2026-11-19

**Decision:**
- **Announcements** are per masjid (`announcements` table, RLS like prayer times: owner, admin and content write; any member reads). Title <= 120 chars, body <= 1000, priority `normal`|`urgent`, optional end time. A SECURITY DEFINER `public_announcements(slug)` returns only the ones active now, urgent first, for signage and widgets. New permission `announcements.write`; `org.test.ts` proves the TypeScript matrix and RLS agree for every role.
- **Admin UI** (masjid page): list with status, post with a duration menu (1/3/7/30 days or until removed; the end time is computed client-side), delete, and the signage address. Fully translated (en/ar/ur).
- **Signage player** (`apps/api/public/display.js` + `display.html`, served at `/display/<slug>?lang=&format=`): dependency-free full-screen page for a TV. Clock, Gregorian and Hijri date, live countdown to the next adhan/iqamah (rolling over to tomorrow's fajr), today's table with the current prayer highlighted, rotating announcements (urgent pre-empt, 10 s rotation). Sizes use `min(vw, vh)` so it fits any TV without scrolling. Every dynamic value is written with `textContent`/`<bdi>` (no innerHTML), under a strict CSP (no inline scripts).
- **Offline:** the page prefetches 7 days of times plus announcements into `localStorage` (refreshed every 10 minutes, retried every minute while offline) and a small service worker (`/display/sw.js`, scope `/display/`) lets the TV reload the page and script without internet. A TV that loses its connection keeps working for up to a week and shows "Offline: showing saved times".
- All data comes from the public endpoints, which are rate limited per IP (120/min); a TV makes 8 requests at start-up and 3 every 10 minutes.

**Tests:** pure logic (time zones incl. DST and midnight, event ordering, countdown rollover, Hijri/Gregorian text, rotation), the page in jsdom with injected time/network/storage against the real `dayView` (offline for 5 days, corrupt or full storage, 404, midnight rollover, RTL, stored-XSS), route/CSP tests, DB and API tests for announcements, UI tests, and a journey step. A **refresh-storm regression** found by the tests (an infinite refresh loop) is guarded by a test that fails fast and a runaway-fetch guard in the harness. Visual check in headless Chrome at 1600x900 and 1280x720 in English and Arabic.

**Known limits (ponytail):**
- Hijri dates use the Umm al-Qura calendar and can differ by a day from local moon sighting; no per-masjid offset yet.
- Countdowns use wall-clock seconds in the masjid's time zone, so they can be off by an hour on the night clocks change.
- No portrait layout, no slideshow of images or flyers, no Google Calendar or YouTube content, no remote screen on/off or device-health reporting (those need a native player or the third-party integrations deferred for later).
- One display layout; there are no templates or colour themes yet.
- Announcements have no scheduling in the future from the UI (the database supports `starts_at`), no editing (delete and re-post), no images.
- The Arabic and Urdu strings in the player are drafts needing native review (ADR 0007).

## Update: Jumu'ah slots (migration 0006)

- **Data:** `jumuah_slots` (per masjid: khutbah time, optional iqamah after it, khateeb up to 100 chars, language up to 30). At most 5 slots (trigger), unique khutbah times, iqamah must follow the khutbah (constraints), composite FK so `org_id` cannot disagree with the masjid. Same editors as prayer times (owner, admin, content); `public_masjid()` now also returns the slots.
- **One source of truth:** `dayView` adds `jumuah` only on Fridays, decided from the masjid's local calendar date (`isFriday` is pure date arithmetic, independent of server time zone), sorted earliest first. The member API, the public API, the widget and the signage player all get it from there.
- **API:** `GET/PUT /v1/masjids/:id/jumuah` (PUT replaces the whole list atomically; `masjid.times.write`). `setJumuah` also refuses up front when the caller cannot write, because under RLS a delete/insert would otherwise "succeed" by changing nothing (found by a test).
- **Widget:** a "Jumu'ah" block on Fridays (khutbah, iqamah, khateeb, language; escaped; en/ar/ur).
- **Signage:** each khutbah and its iqamah are countdown events ("Khutbah in Jumu'ah", "Iqamah in Jumu'ah"); one row per slot on Fridays; the slots are in the 7-day offline copy; table text scales with the row count (`--n`) so extra slots never overflow the screen.
- **Admin UI:** an editor card (add up to 5, remove, save; empty list clears Friday), read-only for roles without `masjid.times.write`, in en/ar/ur.

Limits: Dhuhr still shows on Fridays alongside Jumu'ah (some masajid hold both); no seasonal or date-specific schedules and no one-off special prayers (Eid, Taraweeh, Tahajjud) yet; slots are not tied to a calendar date so a one-off Friday change needs editing and restoring.
