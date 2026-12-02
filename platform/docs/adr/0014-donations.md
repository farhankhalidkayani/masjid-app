# 0014 Donations: campaigns and an append-only ledger (no payment processor yet)

**Status:** accepted 2026-11-20

**Scope:** staff record gifts (cash, check, bank, card taken elsewhere); campaigns with goals; sequential receipts; refunds; reports; year-end statements; public progress. Online giving, recurring gifts and kiosks need the payment adapter (ADR 0012) and are not built.

- **Ledger:** `donations` has no INSERT/UPDATE/DELETE grant for anyone. Gifts are written only by `record_donation()` (SECURITY DEFINER), which checks the caller is owner/admin/finance, validates the campaign belongs to the org, and assigns a **sequential, gap-free receipt number per org per year** (`2026-000123`) from a counter row updated in the same transaction (concurrent recording and failed inserts were tested for duplicates and gaps). Refunds are negative rows with their own receipt. Every gift is audited.
- **Campaigns:** name (unique per org), optional goal, default fund, optional dates, active. Owner/admin manage; owner/admin/finance read. A gift to a campaign takes the campaign's fund unless one is given.
- **Funds:** general, zakat, sadaqah, ramadan, construction, emergency, other. (No restricted/unrestricted flag yet.)
- **Privacy:** only owner/admin/finance read gifts (`donations.read`); `donations.write` (record) is owner/admin/finance; `campaigns.write` is owner/admin. `org.test.ts` proves per role that the TypeScript matrix and RLS agree. Exports (all gifts, year-end statements) are `no-store`, formula-safe CSV and audited.
- **Reports:** yearly summary (total, count, donors, average of positive gifts, by fund and month; refunds subtract), per-donor statements by email with refunds netted (donors who net to zero or less are omitted).
- **Public progress:** `GET /v1/public/masjids/:slug/campaigns` returns only active, in-date campaigns with name, goal, raised total and a capped percentage: no donor, note or receipt data (tested for leakage).
- **UI:** `/orgs/:id/donations`: campaigns with native `<progress>` bars, record-a-gift form (amount parsed to cents, refund by minus sign, receipt number shown after saving), filtered ledger, summary, exports; en/ar/ur.

**Tests (mutation-verified):** ledger immutability, the receipt counter, role checks, refund netting, statement rules, public leakage, validation at the API, the UI per role in three languages, a stale-campaign-menu regression (deterministic), and a real-stack journey (campaign, gift with receipt, refund, summary, statements, public progress). A migration bug found by the tests: a policy helper function had its EXECUTE right revoked, which broke every read.

**Website widget (update 2026-11-20):** `data-campaigns="true"` (and optional `data-currency="EUR"`) on the widget div adds up to three progress bars under the prayer times, from the same public endpoint. Opt-in because the widget lives on other people's sites; the campaigns request is an optional extra (if it fails or is malformed the prayer times still render); names are escaped; Arabic/Urdu isolate amounts left-to-right. Tested in `widget.test.ts` and, mounted in a real DOM, `widget-dom.test.ts`.

**Donate button (update 2026-11-21):** `data-donate-url` on the widget div (see ADR 0017) adds a Donate button to the campaign bars.

**Limits:** no donor records beyond the email on each gift, no pledges or payment plans, no recurring gifts, no multi-currency conversion (totals assume one currency), no PDF receipts (the receipt number is shown and statements are CSV), no fund restrictions, no thermometer on the website widget (the signage screen has one, see below; the public endpoint serves both), the Arabic and Urdu texts are drafts needing native review.

## Update: campaign thermometer on the signage screen

`display.js` fetches `/v1/public/masjids/:slug/campaigns` with each refresh and shows **one active campaign at a time** (rotating every 10 s, like announcements): name, a progress bar (`role="progressbar"` with `aria-valuenow`), "62% · $31,250 of $50,000", or just "$1,250 raised" for a campaign without a goal. The percentage is a whole number clamped to 0 to 100. The currency is the screen address's `?currency=XYZ` (3 capital letters, default `USD`; campaigns have no currency of their own yet) and the symbol always comes from English (Arabic shows "$", not "US$"); inside right-to-left sentences each amount is isolated left-to-right. Campaigns are an *extra*: if their request fails, or the response is malformed, the last list is kept, the prayer times are never affected and the screen does not claim to be offline. They are included in the 7-day offline copy. The table text and row padding shrink with the row count (plus 2.5 rows' worth while the strip is shown), checked in a headless browser for the worst case (Friday with two khutbah slots, two special prayers, an urgent announcement and a campaign) at 1280x720 in Arabic and 1920x1080 in English.
