# 0026 Design system, themes and responsive layout

**Status:** accepted 2026-12-02 (extends ADR 0001 minimal dependencies, ADR 0007 languages and right-to-left)

**Context:** the admin and public pages were a 41-line stylesheet. The goal is a calm, premium, trustworthy interface for masjid and school staff, parents and donors, in English, Arabic and Urdu, on phones as well as desktops, with no UI library (ADR 0001).

## Decisions

- **One stylesheet, semantic tokens** (`apps/masjid-web/src/styles.css`). Components use `var(--surface)`, `var(--accent)`, `var(--line)` and so on, never raw colours. Palette: deep emerald and warm gold on ivory; dark theme on night-green surfaces. Gold is for accents and non-text uses only (it does not reach 4.5:1 on ivory); text colours are chosen for contrast in both themes.
- **Light, dark and system.** The CSS follows the system by default; the theme switch sets `data-theme` on `<html>` and remembers the choice (`theme.ts`, the second thing allowed in browser storage after the language; the quality test pins it to that single key).
- **Right-to-left for free.** Logical properties only (`margin-inline-start`, `inset-inline-end`, `border-start-start-radius`). Arabic and Urdu get their own font stacks and line heights (Urdu Nastaliq needs about 2.1); letter-spacing is forced to 0 for them. The pages were checked mirrored, not just translated.
- **Type.** Inter (variable, Latin subset, 48 KB, OFL licence) is self-hosted in `public/fonts`, so there is no third-party request and the content security policy is unchanged. Arabic and Urdu use the best system fonts. Tabular numerals for times, money and tables.
- **Shell.** Signed in: a sidebar (brand, navigation, language, theme). Signed out and public pages: a slim top bar, and sign-in/sign-up get a split layout with a brand panel (the eight-pointed star motif, which is also the logo and the empty-state mark). One skip link, one `main` landmark, `aria-current` on the current page.
- **In-house icons** (`icons.tsx`, decorative, the text always names the control). No icon library.
- **Responsive.** 1600+ wider content; 1100+ long pages flow into two balanced columns; 860 and below the sidebar becomes a sticky top bar with horizontally scrolling navigation; 640 and below the prayer-times table becomes one card per prayer (`data-label` on cells); 480 and below full-width buttons and tighter padding. Touch devices (`pointer: coarse`) get 44-48px targets and 16px field text (stops iOS zooming into fields). Safe-area insets for notches, a non-sticky bar on short landscape screens, a step-up for 4K. Reduced motion is respected everywhere. Print stays plain paper.
- **Feedback.** Errors, confirmations and notes are tinted boxes with an icon (colour is never the only signal). Loading is a skeleton bar with the same text for screen readers.

## Found by looking at it

- After adding the first membership category, the "add member" form did not appear until the page was reloaded (two components loaded the category list separately). Fixed by loading it once; regression test added and mutation-checked.

## How it is verified

`pnpm e2e:shots` seeds a realistic organisation through the real UI and screenshots every key screen in light, dark, phone (390), tablet (820), desktop (1280), wide (1920), Arabic and Urdu into `e2e/out/shots`. The feature suite's quality part checks every screen at phone width for sideways scrolling, unnamed controls and missing headings, in English, Arabic and Urdu.

## Not done

Arabic and Urdu strings added with this change (brand line, theme labels, skip link) are drafts for native review. The embeddable widget keeps its neutral look on purpose (it lives on other people's sites). The signage screen only got the new colours. In Arabic the "prayer times for today (date, time zone)" heading mixes right-to-left text with a left-to-right date and zone name, and the order of the pieces looks off; that string needs a native-speaker pass.
