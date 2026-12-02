# Feature inventory: Masjid platform (Masjidal + MOHID) and Muntazim

Researched 2026-11-19 in two passes from vendor sites, App Store listings, blogs and search snippets. Vendor claims are unverified. `[?]` = uncertain or conflicting. Goal: scope two products to build.

- **Product A: Masjid platform** = Masjidal + MOHID/Minbr/Khadm merged.
- **Product B: School platform** = Muntazim.

"Src" column: **Ma** = Masjidal only, **Mo** = MOHID only, **Both** = overlap.

Note: MOHID and Muntazim publish no field schemas, role matrices or API docs. Engineer-level detail comes from blogs, FAQs and app listings.

---

# PRODUCT A: MASJID PLATFORM

## A1. Core / platform
| Feature | Src | Notes |
|---|---|---|
| Cloud admin dashboard, real-time sync to all channels (web, app, kiosk, TV QR) | Both | |
| Multi-masjid / regional management | Both | Mo: Regional Portal, HQ coordinates local masajid, regional Zakat, pricing by org size. Ma: multi-site from one dashboard. |
| Role-based access (admins, volunteers) | Both | Ma: full/limited team access (Premium+). Mo: custom roles, no role list published. |
| Free tier, then paid tiers/modules | Both | See A11. |
| Onboarding | Both | Mo: contact form, then signup form and credentials (no self-serve). Ma: free signup at portal.masjidal.com, personal onboarding. |
| Hosting/security: AWS, encrypted storage, SSL, daily backups, no card data stored | Mo | |
| API / Zapier integration (CRM, comms apps, QuickBooks Online) | Mo | Zapier only ($10/mo). No native QuickBooks sync, no public endpoints. Reviewers want API/export access. |
| Data import/export | Mo | Members, programs. |
| Support: priority email/phone on paid tiers | Ma | MOHID reviewers report slow initial support. |
| No transaction limit, no user limit | Mo | |

## A2. Prayer times & masjid info
| Feature | Src | Notes |
|---|---|---|
| Athan + Iqamah time management, auto-synced to all channels | Both | |
| Seasonal/DST changes automated | Ma | |
| Jumu'ah/Friday khutbah and iqamah times, khateeb info | Both | |
| Special times: Taraweeh, Eid, "Sunset + N min" Maghrib | Both | |
| Forbidden-prayer-time screens/countdowns | Both | |
| Iqamah change notifications (color-coded) | Both | |
| Monthly prayer timetable (PDF/URL upload, fallback dynamic link) | Ma | Premium. |
| Masjid profile: address, phone, email, website, contact | Both | |
| Islamic/Hijri date display | Both | |
| Admin-set vs calculated times | Both | Users complain when notifications use calculated times, not the masjid's iqamah. |

## A3. Digital signage (TV displays)
| Feature | Src | Notes |
|---|---|---|
| Prayer-time screens, 30+ templates | Both | Ma: Al-Iqamah. Mo: Signage Player. |
| Athan/Iqamah countdowns, last-minute countdown screen | Both | |
| Announcements, images/flyers, Google Slides, YouTube, web content | Ma | |
| Event display, Google Calendar sync to screens and app | Ma | |
| Daily verse/dua/hadith rotation | Ma | |
| Janazah (funeral) announcement templates | Ma | |
| Scrolling ticker, 12/24-hour format, logo/colors/branding | Ma | |
| Multi-zone, multi-TV, split screen, portrait/landscape | Both | |
| Scheduling by time and screen; remote management of all screens | Both | |
| Donation QR codes + live progress bar/thermometer on screens | Both | |
| Sponsor names on displays | Ma | |
| Custom font/theme/blocks, horizontal + vertical layouts | Mo | |
| Automatic screen on/off control | Mo | |
| Community event/ads display | Mo | |
| Player options: existing smart TV app (Google/Android/Fire TV, Chromecast) or dedicated player | Both | Ma $119.99, Mo $100. Offline for several days, auto-resume after power loss, no ads. |
| Device health: online/offline, errors, OTA "no-touch" updates, location, battery (mTAP) | Mo | Via Khadm. |
| Copy layouts to multiple screens | Mo | |
| Free-tier signage limits | Ma | One screen/zone per page `[?]` vs "unlimited identical screens" per FAQ. |

## A4. Donations & fundraising
| Feature | Src | Notes |
|---|---|---|
| Online donation form (banner, categories, amounts), embeddable on website | Both | |
| One-time and recurring giving: daily/weekly/monthly/quarterly/annual | Both | Mo blog. Donor can update, pause or cancel; failed payments flagged, no retry logic described. |
| Recurring via web, kiosk, card, QR, email link, social link | Mo | |
| Suggested + custom amounts ($25/$50/$100/$250+) | Both | |
| Apple Pay, Google Pay, cards; ACH/eCheck | Both | Ma: Stripe. Mo: processors not named. Minbr users want eCheck. |
| Donor covers fees ("Donor Pay") | Mo | |
| Automatic receipts; year-end/bulk tax receipts | Both | Mo: admin-issued, members can self-download. |
| Donor CRM: profiles, history, notes, filters, list export | Both | |
| Donation/pledge tracking, refunds | Ma | |
| Campaigns: goal-based, seasonal, events, programs, memberships, live in-person | Both | |
| Fundraising events: ticket sales, floor collection, pledge tracking, reminders | Mo | Tickets via web/kiosk/link/social. |
| Virtual fundraiser (vFR): story, video, goal, shareable link, progress, live-stream appeals | Mo | Free. |
| Ramadan/Iftar campaigns: 30-night calendar, sponsorship tiers, auto yearly reset | Ma | |
| Sponsor-a-Musalla | Ma | |
| Fund categories: General, Zakat, Sadaqah, Ramadan, construction, expansion, emergency, campaigns, restricted/unrestricted | Mo | From blog. |
| Donor analytics | Both | See A7 for report list. |
| In-app giving, stored cards, push reminders | Both | |
| Donation kiosk (touchscreen, tap-to-pay, branded campaigns, event tickets, failed-txn logs) | Both | Ma 15.6"/21.5". Mo $999 + $25/mo. Settles to masjid bank. |
| Tap-to-donate devices (mTAP Frame/Lite/Box) with POS mode for food/items | Mo | $249-$499. |
| Handheld readers + phone app for volunteers | Both | Ma: mDonate (staff-only, Stripe reader, multi-volunteer shared dashboard, by-event tracking). Mo: MPM Neo S700, MPM Pro (legacy), Tap & Pay Android app, $250 chip reader. |
| Donate button/link to external page (masjid site or PayPal) | Ma | Premium. Not processed by Masjidal. |

## A5. Membership
| Feature | Src | Notes |
|---|---|---|
| Unlimited categories; individual/family/group; free or paid | Mo | |
| Online sign-up or admin entry; custom forms and fields | Mo | |
| Approval workflow | Mo | |
| Auto-renewal, renewal reminders, fee/balance tracking | Mo | |
| Promo codes | Mo | |
| Demographic reports, import/export | Mo | |
| Member portal: receipts, tax summaries, blogs, bulletin boards, program sign-up, discounted tickets | Mo | Moderation/posting detail not published. |
| Memberships as donation campaign type | Ma | |

## A6. Programs / classes / events
| Feature | Src | Notes |
|---|---|---|
| Programs of any length, recurring, copyable; class timing changes | Mo | |
| Per-program online registration link + custom registration forms | Mo | Also via kiosk, Minbr, MOHID. |
| One-time/recurring payment, pro-rated fees, promo codes (early bird, aid) | Mo | |
| Coordinator notifications, reports, import/export | Mo | |
| Event calendar (Google Calendar sync) | Ma | |
| Event flyers + ticket links in app | Ma | |
| Scheduler: hall/room booking, real-time slots, online reservation, conflict avoidance, weddings, rentals | Mo | |

## A7. Zakat, finance & reporting
| Feature | Src | Notes |
|---|---|---|
| Zakat/Fitra recipient records, categories, eligibility, document upload | Mo | |
| Approval workflow, one-time/monthly disbursement (cash/check), allocation logs | Mo | |
| Cross-masjid sync to prevent duplicate payouts | Mo | |
| Zakat as restricted fund | Mo | Reviewer claim. |
| Financial reports: real-time donations/memberships/event revenue | Mo | **No GL, chart of accounts, reconciliation tool or export formats described.** Candidate gap to beat. |
| Reconciliation flow: Collect, Record, Reconcile, Categorize, Verify, Report, Audit | Mo | Blog guidance, not a tool. Match cash vs deposit, web/app vs processor, kiosk vs kiosk report, card vs settlements; flag unmatched, allow timing differences. |
| Transaction fields: payment reference, gross, fee, donor link, campaign/fund | Mo | |
| Reconciliation report fields: date, amount, method, status, category, fee, refund, bank deposit, discrepancy | Mo | |
| Report types (11): by period, payment method, campaign vs goal, fund, cash, web/app, kiosk, card/settlement, fees, refunds/chargebacks, outstanding reconciliation items | Mo | |
| Metrics (10): total, average gift, recurring revenue and donors, retention YoY, new, returning, by fund, by campaign (goal, raised, donors, avg gift, duration), online vs in-person, seasonal trends (Ramadan/Eid/Dhul-Hijjah/year-end) | Mo | |
| Bulletin board / blog | Mo | `[?]` no module detail found. |

## A8. Communication
| Feature | Src | Notes |
|---|---|---|
| Push notifications (announcements, events, Ramadan/Eid) | Both | Ma: Premium. |
| Email + SMS announcements (scheduled, automated, personalized, open/delivery stats) | Mo | Via customer's Mailchimp + Twilio accounts. |
| Priority pop-up announcements, color-coded by priority, links | Ma | |
| Admin to community chat | Mo | Khadm. Old App Store listing: encrypted messenger to Minbr users; current mohid.net: device/screen admin. Build both. |
| Member welcome/renewal automation | Mo | |

## A9. Website integration
| Feature | Src | Notes |
|---|---|---|
| Prayer-times widget (Athan + Iqamah) | Both | Ma: free tier. |
| Monthly timetable widget (3 layouts), embed code via masjid_id | Ma | |
| Announcement + countdown widgets | Ma | |
| Donation/fundraiser widgets and forms | Both | Ma: Ultimate. |
| Website build service | Mo | $999 + $30/mo. |

## A10. End-user mobile app (Athan+ / Minbr)
| Feature | Src | Notes |
|---|---|---|
| Find nearby masjids, favorites, follow multiple masajid | Both | Ma: masjid must register to appear. |
| Masjid athan/iqamah/jumu'ah times, contact, directions | Both | |
| Nearest Jumu'ah lookup | Ma | v3.8.1. |
| Iqamah reminders (N minutes before), countdown to next prayer | Both | |
| Announcements + events feed, community board (news + ads) | Both | |
| Donate in app, Apple/Google Pay | Both | |
| Register for programs, buy tickets, redeem coupons | Mo | |
| QR scan to donate/register/check times | Both | |
| Calculated times for any location; calculation method, Asr method, Hijri offset | Ma | Exact method list not found. |
| Five daily athan alerts, Fajr wake-up | Ma | Reciter choice NOT confirmed. |
| Qibla compass | Both | |
| Hijri calendar | Ma | |
| Daily Quran verse, hadith, dua, duas and adhkar | Ma | |
| Islamic radio (various languages), live Makkah/Madinah streams | Ma | |
| Ramadan Suhoor/Iftar times, travel mode | Ma | |
| Home/lock-screen widgets, countdown widgets, Apple Watch | Both | Ma: widget times sometimes differ from in-app (complaint). |
| Offline use for the day after sync | Ma | |
| Masjid social feeds, live YouTube streams/lectures, learning resources | Mo | |
| Languages | Ma | English + Arabic. |
| Custom branded per-masjid app (white-label) | Mo | Minbr/"MyMohid" `[?]`. Ma: custom logo/branding on shared app. |
| Admin analytics: installs, engagement | Mo | |
| Background location use | Mo | Minbr. |
| Known issues to beat | Both | Athan+: inconsistent notifications. Minbr: hangs/never loads, no eCheck, no weekly prayer view. |
| Athan+ TV (consumer, $2.99/mo), Athan Frame hardware | Ma | Frame: 8/10/14" touchscreen, Wi-Fi, Bluetooth speaker, custom athan mp3 via USB, manual clock, stand-alone fallback, Quran player, $140-190. Likely out of scope. |

## A11. Pricing benchmarks
**Masjidal** (monthly): Free $0 / Professional $20 (signage suite, multi-TV) / Premium $40 (full app, team members, push, custom buttons) / Ultimate $90 (donation platform). 15-day trial, annual saves up to 20%, 0% platform commission plus Stripe fees. Source pages conflict on tiers `[?]`.

**MOHID** (monthly): Basic $99-109 / Professional $199-219 / PRO-ECO build-your-own $99-239 (about $20 per module). Add-ons: kiosk $999 + $25/mo, mTAP $249-499 + $15/mo + $0.50/txn, signage player $100, chip reader $250, Khadm $9.99/mo, Zapier $10/mo, website $999 + $30/mo. Fees: Donor Pay 3.32% + $0.32; Fixed 2.55% + $0.30; Interchange-plus 0.30% + $0.30.

**Positioning gap:** Masjidal is cheap and display/app-first with weak membership/CRM. MOHID is heavy on back-office and pricier. Merged product = Masjidal's free tier and polish plus MOHID's back-office modules.

## A12. Reviews / weak spots to beat
- MOHID: Capterra/SoftwareAdvice 4.4 (18), G2 5.0 (1). Complaints: slow support, hard-to-find features, training needed, limited report/form customization, no API.
- Athan+: 4.6 from 209 ratings; notification inconsistency.
- Masjidal has no membership or CRM beyond donors.

## A13. Masjidal admin portal fields (for data model)
- Account > Masjid Info (all tiers): website, phone, email, address.
- Premium only: donation page URL, Google Calendar URL, QR registration URL, monthly prayer-timing URL (page or PDF), logo (PNG/JPG, under 200 px).

---

# PRODUCT B: SCHOOL PLATFORM (Muntazim)

Islamic school/madrasa management by DeenTek. Web app (v3.5), free Parent App (iOS, Android `[?]`), free Teacher App (Android confirmed, iOS presumed).

## B1. Platform / org
| Feature | Audience | Notes |
|---|---|---|
| Central dashboard: configurable widgets, visualizers, real-time data, custom reports in multiple formats | Admin | Shows enrollment, fees, performance. |
| Multiple schools/campuses/programs/courses under one account | Admin | Each with own identity, rules, settings, calendar, events. |
| Master admin sees all; school admins scoped | Admin | |
| Per-school fee structures, plans, due dates, reports | Admin | |
| Messaging targeted to school/campus/class or global | Admin | |
| Unified parent portal across schools; bulk actions | Admin, parent | |
| User management: role-based access, custom roles, privilege levels, activity monitoring | Admin | Roles: admins, teachers, staff. |
| User data import: students, teachers, lesson planner, enrollment; CSV, Excel, XML; validation of discrepancies | Admin | No template published. |
| Onboarding service: setup, data migration, staff training | Admin | Vendor service. |
| MOHID integration: Muntazim changes auto-transfer to MOHID for financial ops and member discounts | Admin | One-way confirmed; fields/frequency/auth not documented `[?]`. |
| Program types: full-time, weekend, hifz, after-school Quran, tuition | Admin | Quran program management sits under Multiple Schools. |
| "Muntazim Lite" tier for small schools | Admin | No details. |
| Cloud, no install; security: encryption, access controls, backups | Admin | |

## B2. Admissions
| Feature | Audience | Notes |
|---|---|---|
| Online + in-person application forms | Admin, applicant | |
| Inquiry to enrollment workflow, status tracking | Admin | |
| Document upload and gathering, "automated verification" | Applicant | `[?]` no detail. |
| Custom criteria per program/level | Admin | |
| Bulk/paperless enrollment, automated flows, waitlists (blog) | Admin | |
| Promo codes | Admin | |
| Admission trend reports | Admin | |

## B3. Fee management
| Feature | Audience | Notes |
|---|---|---|
| Multiple fee types/categories (registration, book, field trip, tuition, library, transport), one-time or recurring | Admin | |
| Assign by grade/course | Admin | |
| Auto invoicing, autopay, ACH/card/check, auto receipts | Admin, parent | Processor not named. |
| Sibling/member discounts (% or fixed) | Admin | |
| Payment plans: monthly/quarterly/full | Parent | |
| Reminders pre-due and overdue | Admin | |
| Partial refunds | Admin | |
| Balance tracking, overdue reports, financial reports, payment history | Admin | |
| Parent online view/pay with history and receipts | Parent | |

## B4. Academics (SIS)
| Feature | Audience | Notes |
|---|---|---|
| Student records/profiles, contacts, class assignments | Admin | |
| Curriculum/course management | Admin | |
| Attendance: present/absent/late, full-day, part-day, excused/pre-approved | Teacher, parent | Customizable policy; in-person or virtual classes. |
| Attendance reports: daily/weekly/monthly, absenteeism trends, class-wise, per-student; export Excel/PDF | Admin | |
| Auto parent notifications for attendance, grades, assignments | Parent | |
| Assignments: create, deadline, distribute, submissions, feedback, grading | Teacher, parent | Essays, projects, quizzes; per-course parameters; multi-teacher collaboration; plagiarism checker (named only); customizable submission standards. |
| Gradebook: multiple grading periods per term, GPA, honors, custom scales | Teacher | Scale types not listed. |
| Grade lock step, then report cards and transcripts; custom report-card layouts | Teacher, parent | |
| Progress reports daily/weekly/monthly/year-end | Admin, teacher | |
| Customizable academic policies and reporting formats | Admin | |
| Staff collaboration | Teacher | |

## B5. Lesson planner
| Feature | Audience | Notes |
|---|---|---|
| Plans with objectives, resources, assessments | Teacher | |
| Multi-subject/class, templates (traditional/blended/online) | Teacher | |
| Multimedia, textbook, web resources | Teacher | |
| Daily task planner | Teacher | |
| Share/co-edit with colleagues and parents | Teacher | |
| Used for hifz: daily memorization and revision lesson content | Teacher | Workaround for lack of Quran schema. |

## B6. Communication
| Feature | Audience | Notes |
|---|---|---|
| Central hub: email, SMS, in-app chat | All | SMS/email vendor not named. |
| School-wide + personal announcements, instant notifications | Admin, parent | |
| Chat with school-admin contact list | Parent | |
| Role-based alerts, adjustable frequency | All | |
| Document sharing, group discussions, auditable conversation history | All | |
| Events/deadline notices, class schedules, school calendar | Parent | |

## B7. Portals / apps
| Feature | Audience | Notes |
|---|---|---|
| Parent web portal: progress, attendance, report cards, fees, messages | Parent | |
| Teacher web portal: lesson planning, assignments, submissions, grading, parent messaging | Teacher | |
| Parent mobile app: real-time grades, download/submit assignments, announcements, class notifications, transcripts, fee pay, calendar, attendance | Parent | Free. iOS v3.2.1, iOS 15.6+, iPhone/iPad/Mac/Vision, released 2021-11-20, 5.0 from 1 rating. |
| Teacher mobile app: check-in/out and own attendance history | Teacher | |
| - Student attendance by class/subject | Teacher | |
| - Create/edit assignments with instructions, due date, attachments; status active/completed/cancelled | Teacher | |
| - Student info: profile, contacts, attendance history, grades, records | Teacher | |
| - Grading: review submissions, enter marks | Teacher | |
| - Parent messaging, announcements, password change | Teacher | |
| - Teachers see only assigned classes/subjects; multi-school switcher | Teacher | |
| Student portal | Student | No separate login documented; students appear to use the Parent App. Web portals page says students are not a separate role. FAQ claims forums/resource libraries/interactive activities `[?]`. |

## B8. Islamic-specific (gaps = opportunity)
Muntazim markets to madrasas and hifz programs but has **no structured Quran/hifz tracking** (surah/ayah/juz, sabaq/sabqi/manzil). Its blog describes generic levels/groups/goals, attendance, progress records ("recitations, revisions, results documented as they happen") and parent updates, and admits hifz support is less specific than competitors (SchoolCues, Alif Cloud). No Hijri calendar, Ramadan scheduling, Salah monitoring, Arabic/Urdu UI, WhatsApp or offline mode found (per competitor Ilmify, conflict of interest `[?]`). Languages are not stated anywhere.

**Differentiators worth building:** hifz/Quran progress tracking, Hijri-aware calendar and Ramadan schedule, Arabic/Urdu UI, WhatsApp notifications, student portal, tight integration with the masjid platform (shared members, donations, announcements, fee discounts).

## B9. Pricing benchmark
Two conflicting lists on the pricing page `[?]` (vendor blog matches list B):

| Students | List A | List B |
|---|---|---|
| 1-75 | $150 flat/mo | $100 flat/mo |
| 76-150 | $2.00/student | $1.25/student |
| 151-300 | $1.60 | $0.90 |
| 301-500 | $1.25 | $0.65 |
| 501+ | $0.89 | $0.45 |

Promo seen: 25% off for the new school year. Pricing page also shows a 16-item and a 7-item feature list, tier mapping unclear.

---

# Suggested build order (opinion, not from research)
1. **A:** prayer times + masjid profile + website widget + app (free-tier core), then signage, then donations, then membership/programs, then zakat and reporting.
2. **B:** SIS core (students, attendance, grades) + parent and teacher apps, then fees, then admissions, then hifz tracking.
3. Share one auth/org/payment layer between A and B (MOHID/Muntazim already integrate).

# Still unknown (cannot be resolved from public sources)
- **Masjidal:** exact calculation-method list, donation categories, notification-type enumeration, API/embed docs, signage-player and kiosk pages, most help articles, Android version history.
- **MOHID:** bulletin board, blog and communication module detail, MOHID EMV, MyMohid, signage-player page (URL 404), role matrix, field lists, release history, payment processors.
- **Muntazim:** Google Play package, version history beyond 3.2.1, reviews on G2/Capterra, YouTube demos, help docs, 47 of 50 blog posts, import templates, languages, payment processor, SMS/email vendor.
- Vendor numbers that conflict (masjid counts, tiers, price lists) are flagged inline.
