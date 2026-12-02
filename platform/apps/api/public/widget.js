/*
 * Masjid prayer-times widget. No dependencies; renders in a shadow root so site CSS cannot break it.
 *   <div data-masjid-widget="your-slug" data-format="12"></div>
 *   <script src="https://YOUR-API/widget.js" async></script>
 * Options on the div: data-format="12"|"24" (default 12), data-date="YYYY-MM-DD" (default: today at the masjid),
 * data-lang="en"|"ar"|"ur" (default: the page's lang attribute, else en; Arabic and Urdu render right-to-left).
 * data-donate-url="https://site/donate/slug" adds a Donate button under the campaigns (https only).
 * data-campaigns="true" shows progress bars for the masjid's active fundraising campaigns (data-currency="USD", any ISO code; default USD).
 * NOTE: the Arabic and Urdu texts are drafts without a native reviewer; have them reviewed before release.
 */
(function () {
  "use strict";
  var ORDER = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
  var T = {
    en: { dir: "ltr", names: { fajr: "Fajr", sunrise: "Sunrise", dhuhr: "Dhuhr", asr: "Asr", maghrib: "Maghrib", isha: "Isha" }, prayer: "Prayer", adhan: "Adhan", iqamah: "Iqamah",
          jumuah: "Jumu'ah", fund: "Fundraising", donate: "Donate", campOf: "{raised} of {goal}", campRaised: "{raised} raised", special: "Special prayers today", estimated: "* Times estimated for this latitude.", loading: "Loading prayer times...", notFound: "Masjid not found.", failed: "Could not load prayer times." },
    ar: { dir: "rtl", names: { fajr: "الفجر", sunrise: "الشروق", dhuhr: "الظهر", asr: "العصر", maghrib: "المغرب", isha: "العشاء" }, prayer: "الصلاة", adhan: "الأذان", iqamah: "الإقامة",
          jumuah: "صلاة الجمعة", fund: "حملات التبرع", donate: "تبرّع", campOf: "{raised} من {goal}", campRaised: "تم جمع {raised}", special: "صلوات خاصة اليوم", estimated: "* الأوقات تقديرية لهذا خط العرض.", loading: "جارٍ تحميل مواقيت الصلاة...", notFound: "المسجد غير موجود.", failed: "تعذر تحميل مواقيت الصلاة." },
    ur: { dir: "rtl", names: { fajr: "فجر", sunrise: "طلوعِ آفتاب", dhuhr: "ظہر", asr: "عصر", maghrib: "مغرب", isha: "عشاء" }, prayer: "نماز", adhan: "اذان", iqamah: "اقامت",
          jumuah: "نمازِ جمعہ", fund: "عطیات کی مہمیں", donate: "عطیہ دیں", campOf: "{goal} میں سے {raised}", campRaised: "{raised} جمع ہوئے", special: "آج کی خصوصی نمازیں", estimated: "* اس عرض بلد کے لیے اوقات تخمینی ہیں۔", loading: "اوقاتِ نماز لوڈ ہو رہے ہیں...", notFound: "مسجد نہیں ملی۔", failed: "اوقاتِ نماز لوڈ نہیں ہو سکے۔" }
  };
  /** Any BCP-47 tag -> one of our languages, else English. */
  function lang(x) { var b = String(x || "").toLowerCase().split("-")[0]; return Object.prototype.hasOwnProperty.call(T, b) ? b : "en"; }
  var CSS =
    ":host{display:block;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1f2937}" +
    ".w{border:1px solid #d1d5db;border-radius:12px;padding:16px;max-width:360px;background:#fff}" +
    "h2{margin:0;font-size:18px}.d{margin:2px 0 12px;font-size:13px;color:#6b7280}" +
    "table{width:100%;border-collapse:collapse}th{font-size:12px;color:#6b7280;text-align:end;font-weight:600}th:first-child{text-align:start}" +
    "td{padding:8px 0;border-top:1px solid #f3f4f6;text-align:end;font-variant-numeric:tabular-nums}td:first-child{text-align:start;font-weight:600}" +
    ".bar{height:8px;border-radius:4px;background:#e5e7eb;overflow:hidden;margin:4px 0}.bar>i{display:block;height:100%;background:#047857}.g{display:inline-block;margin:6px 0 0;padding:8px 14px;border-radius:8px;background:#047857;color:#fff;text-decoration:none;font-size:14px;font-weight:600}.c{margin:8px 0}.c p{margin:0;font-size:13px}.n{margin:10px 0 0;font-size:12px;color:#6b7280}h3{margin:14px 0 4px;font-size:14px}table.j td{font-size:13px;font-weight:400}table.j td:first-child{font-weight:600}.e{color:#b91c1c}[dir=rtl]{line-height:1.7}";

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  /** "17:05" -> "5:05 PM" (12h) or unchanged (24h); Arabic/Urdu use their own AM/PM words with Latin digits. Malformed renders empty. */
  function fmt(hhmm, h12, lg) {
    var m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm || "");
    if (!m) return "";
    if (!h12) return hhmm;
    var h = +m[1];
    if (lg && lg !== "en") {
      try {
        return new Intl.DateTimeFormat(lg + "-u-nu-latn", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" })
          .format(new Date(Date.UTC(2000, 0, 1, h, +m[2]))).replace(/[\u202f\u00a0]/g, " ");
      } catch (e) { /* fall through to the English form */ }
    }
    return (h % 12 || 12) + ":" + m[2] + " " + (h >= 12 ? "PM" : "AM");
  }
  /** Friday khutbah slots (only present on Fridays). Every dynamic value is escaped. */
  function renderJumuah(view, L, h12, lg) {
    if (!view.jumuah || !view.jumuah.length) return "";
    var rows = view.jumuah.map(function (s) {
      var who = (s.khateeb ? "<bdi>" + esc(s.khateeb) + "</bdi>" : "") + (s.khateeb && s.language ? " &middot; " : "") + (s.language ? "<bdi>" + esc(s.language) + "</bdi>" : "");
      return "<tr><td><bdi>" + esc(fmt(s.khutbah, h12, lg)) + "</bdi></td><td>" + (s.iqamah ? L.iqamah + " <bdi>" + esc(fmt(s.iqamah, h12, lg)) + "</bdi>" : "") + "</td><td>" + who + "</td></tr>";
    }).join("");
    return "<h3>" + L.jumuah + "</h3><table class='j'><tbody>" + rows + "</tbody></table>";
  }
  /** Special prayers (Eid, Taraweeh, ...) covering today. Every dynamic value is escaped. */
  function renderSpecial(view, L, h12, lg) {
    if (!view.special || !view.special.length) return "";
    var rows = view.special.map(function (e) {
      return "<tr><td><bdi>" + esc(fmt(e.time, h12, lg)) + "</bdi></td><td><bdi>" + esc(e.title) + "</bdi>" + (e.note ? "<br><small><bdi>" + esc(e.note) + "</bdi></small>" : "") + "</td></tr>";
    }).join("");
    return "<h3>" + L.special + "</h3><table class='j'><tbody>" + rows + "</tbody></table>";
  }
  /** "$1,250" / "$1,250.50": English symbol (an Arabic page would otherwise print "US$"), Latin digits. Bad currency codes fall back to "12.50 XXX". */
  function money(cents, currency, lg) {
    try {
      var fr = cents % 100 === 0 ? 0 : 2;
      var sym = new Intl.NumberFormat("en", { style: "currency", currency: currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).filter(function (p) { return p.type === "currency"; })[0].value;
      return sym + new Intl.NumberFormat(lg + "-u-nu-latn", { minimumFractionDigits: fr, maximumFractionDigits: fr }).format(cents / 100);
    } catch (e) { return (cents / 100).toFixed(2) + " " + currency; }
  }
  /** Whole percent of the goal, never above 100 or below 0; null when there is no goal. */
  function percent(c) { return c && c.goalCents > 0 ? Math.max(0, Math.min(100, Math.floor((c.raisedCents * 100) / c.goalCents))) : null; }
  /** Progress bars for active campaigns (at most three). `list` is the JSON from /v1/public/masjids/:slug/campaigns. Every dynamic value is escaped. */
  function renderCampaigns(list, L, currency, lg, donateUrl) {
    if (!list || !list.length) return "";
    var iso = function (x) { return L.dir === "rtl" ? "\u2066" + x + "\u2069" : x; };
    var rows = list.slice(0, 3).map(function (c) {
      var pct = percent(c), raised = iso(money(c.raisedCents, currency, lg));
      var text = pct === null ? L.campRaised.replace("{raised}", raised) : pct + "% \u00b7 " + L.campOf.replace("{raised}", raised).replace("{goal}", iso(money(c.goalCents, currency, lg)));
      return "<div class='c'><p><bdi>" + esc(c.name) + "</bdi></p>" +
        (pct === null ? "" : "<div class='bar' role='progressbar' aria-label='" + esc(c.name) + "' aria-valuemin='0' aria-valuemax='100' aria-valuenow='" + pct + "'><i style='width:" + pct + "%'></i></div>") +
        "<p class='d'>" + esc(text) + "</p></div>";
    }).join("");
    var link = donateUrl && /^https:\/\//.test(donateUrl) ? "<a class='g' href='" + esc(donateUrl) + "' target='_blank' rel='noopener'>" + L.donate + "</a>" : "";
    return "<h3>" + L.fund + "</h3>" + rows + link;
  }
  /** `view` is the JSON from /v1/public/masjids/:slug/times. Every dynamic value is escaped. */
  function renderTimes(view, opts) {
    var lg = lang(opts && opts.lang), L = T[lg];
    var h12 = !(opts && opts.format === "24");
    var any = ORDER.some(function (p) { return view.times[p] && view.times[p].iqamah; });
    var approx = ORDER.some(function (p) { return view.times[p] && view.times[p].approximated; });
    var rows = ORDER.map(function (p) {
      var t = view.times[p];
      if (!t) return "";
      return "<tr><td>" + L.names[p] + "</td><td><bdi>" + esc(fmt(t.adhan, h12, lg)) + "</bdi></td>" + (any ? "<td><bdi>" + esc(fmt(t.iqamah, h12, lg)) + "</bdi></td>" : "") + "</tr>";
    }).join("");
    return "<style>" + CSS + "</style><div class='w' dir='" + L.dir + "' lang='" + lg + "'><h2><bdi>" + esc(view.masjid) + "</bdi></h2><p class='d'><bdi>" + esc(view.date) + "</bdi></p>" +
      "<table><thead><tr><th>" + L.prayer + "</th><th>" + L.adhan + "</th>" + (any ? "<th>" + L.iqamah + "</th>" : "") + "</tr></thead><tbody>" + rows + "</tbody></table>" + renderJumuah(view, L, h12, lg) + renderSpecial(view, L, h12, lg) +
      renderCampaigns(opts && opts.campaigns, L, opts && opts.currency || "USD", lg, opts && opts.donateUrl) + (approx ? "<p class='n'>" + L.estimated + "</p>" : "") + "</div>";
  }
  function renderError(msg, lg) { return "<style>" + CSS + "</style><div class='w' dir='" + T[lang(lg)].dir + "'><p class='e'>" + esc(msg) + "</p></div>"; }

  if (typeof module !== "undefined" && module.exports) { module.exports = { renderTimes: renderTimes, renderCampaigns: renderCampaigns, money: money, percent: percent, renderError: renderError, fmt: fmt, esc: esc, lang: lang, T: T }; return; }

  var script = document.currentScript;
  var base = script && script.src ? new URL(script.src).origin : "";
  function mount(el) {
    var slug = el.getAttribute("data-masjid-widget");
    var root = el.shadowRoot || (el.attachShadow ? el.attachShadow({ mode: "open" }) : el);
    var date = el.getAttribute("data-date");
    var lg = lang(el.getAttribute("data-lang") || document.documentElement.lang);
    var cur = String(el.getAttribute("data-currency") || "USD").toUpperCase();
    var opts = { format: el.getAttribute("data-format"), lang: lg, donateUrl: el.getAttribute("data-donate-url"), currency: /^[A-Z]{3}$/.test(cur) ? cur : "USD" };
    var wantCamps = el.getAttribute("data-campaigns") === "true";
    root.innerHTML = renderError(T[lg].loading, lg);
    // Campaigns are optional extras: if they fail the prayer times still show.
    var camps = wantCamps ? fetch(base + "/v1/public/masjids/" + encodeURIComponent(slug) + "/campaigns").then(function (r) { return r.ok ? r.json() : []; }).then(function (j) { return Array.isArray(j) ? j : j && Array.isArray(j.campaigns) ? j.campaigns : []; }).catch(function () { return []; }) : Promise.resolve([]);
    fetch(base + "/v1/public/masjids/" + encodeURIComponent(slug) + "/times" + (date ? "?date=" + encodeURIComponent(date) : ""))
      .then(function (r) { if (!r.ok) throw new Error(r.status === 404 ? T[lg].notFound : T[lg].failed); return r.json(); })
      .then(function (v) { return camps.then(function (c) { opts.campaigns = c; root.innerHTML = renderTimes(v, opts); }); })
      .catch(function (e) { root.innerHTML = renderError(e.message, lg); });
  }
  function init() { Array.prototype.forEach.call(document.querySelectorAll("[data-masjid-widget]"), mount); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
