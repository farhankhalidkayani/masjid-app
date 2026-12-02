/*
 * Masjid signage player: a full-screen page for a TV, served at /display/<slug>[?lang=en|ar|ur&format=12|24&currency=USD].
 * No dependencies. Shows the clock, Gregorian + Hijri date, a live countdown to the next adhan/iqamah, today's prayers
 * and rotating announcements. It prefetches 7 days of times into localStorage, so it keeps working if the internet drops.
 * NOTE: the Arabic and Urdu texts are drafts without a native reviewer; have them reviewed before release.
 * ponytail: Hijri dates use the Umm al-Qura calendar (may differ by a day from local moon sighting); DST change nights can be off by an hour.
 */
(function () {
  "use strict";
  var ORDER = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
  var DAY = 86400, ROTATE_MS = 10000, OFFLINE_DAYS = 7;
  var T = {
    en: { dir: "ltr", names: { fajr: "Fajr", sunrise: "Sunrise", dhuhr: "Dhuhr", asr: "Asr", maghrib: "Maghrib", isha: "Isha", jumuah: "Jumu'ah" }, prayer: "Prayer", adhan: "Adhan", iqamah: "Iqamah",
          khutbahIn: "Khutbah in", until: "{t} in", campOf: "{raised} of {goal}", campRaised: "{raised} raised", adhanIn: "Adhan in", iqamahIn: "Iqamah in", sunriseIn: "Sunrise in", offline: "Offline: showing saved times", loading: "Loading...", notFound: "Masjid not found", urgent: "Urgent" },
    ar: { dir: "rtl", names: { fajr: "الفجر", sunrise: "الشروق", dhuhr: "الظهر", asr: "العصر", maghrib: "المغرب", isha: "العشاء", jumuah: "الجمعة" }, prayer: "الصلاة", adhan: "الأذان", iqamah: "الإقامة",
          khutbahIn: "الخطبة بعد", until: "{t} بعد", campOf: "{raised} من {goal}", campRaised: "تم جمع {raised}", adhanIn: "الأذان بعد", iqamahIn: "الإقامة بعد", sunriseIn: "الشروق بعد", offline: "غير متصل: عرض الأوقات المحفوظة", loading: "جارٍ التحميل...", notFound: "المسجد غير موجود", urgent: "عاجل" },
    ur: { dir: "rtl", names: { fajr: "فجر", sunrise: "طلوعِ آفتاب", dhuhr: "ظہر", asr: "عصر", maghrib: "مغرب", isha: "عشاء", jumuah: "جمعہ" }, prayer: "نماز", adhan: "اذان", iqamah: "اقامت",
          khutbahIn: "خطبہ میں", until: "{t} میں", campOf: "{goal} میں سے {raised}", campRaised: "{raised} جمع ہوئے", adhanIn: "اذان میں", iqamahIn: "اقامت میں", sunriseIn: "طلوعِ آفتاب میں", offline: "آف لائن: محفوظ شدہ اوقات دکھائے جا رہے ہیں", loading: "لوڈ ہو رہا ہے...", notFound: "مسجد نہیں ملی", urgent: "فوری" }
  };

  function lang(x) { var b = String(x || "").toLowerCase().split("-")[0]; return Object.prototype.hasOwnProperty.call(T, b) ? b : "en"; }
  function hm(s) { var m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s || ""); return m ? +m[1] * 3600 + +m[2] * 60 : null; }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function addDays(date, n) { var d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n)); return d.toISOString().slice(0, 10); }
  var clean = function (s) { return s.replace(/[  ]/g, " "); };

  /** The wall clock at the masjid: its calendar date and seconds since local midnight. */
  function localNow(tz, ms) {
    var p = {};
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    return { date: p.year + "-" + p.month + "-" + p.day, secs: +p.hour * 3600 + +p.minute * 60 + +p.second };
  }

  /** Chronological events of one day: adhan (or sunrise) and, when set, iqamah. */
  function events(day) {
    var out = [];
    ORDER.forEach(function (p) {
      var t = day && day[p];
      if (!t) return;
      var a = hm(t.adhan);
      if (a !== null) out.push({ prayer: p, kind: p === "sunrise" ? "sunrise" : "adhan", secs: a });
      var i = p === "sunrise" ? null : hm(t.iqamah);
      if (i !== null && a !== null && i > a) out.push({ prayer: p, kind: "iqamah", secs: i });
    });
    // Friday khutbah slots ride along on the day object as `jumuah`: the khutbah and, when set, its iqamah are events too.
    (day && Array.isArray(day.jumuah) ? day.jumuah : []).forEach(function (s) {
      var k = hm(s.khutbah), i = hm(s.iqamah);
      if (k !== null) out.push({ prayer: "jumuah", kind: "khutbah", secs: k });
      if (i !== null && k !== null && i > k) out.push({ prayer: "jumuah", kind: "iqamah", secs: i });
    });
    (day && Array.isArray(day.special) ? day.special : []).forEach(function (e) { // Eid, Taraweeh, ...: one event at its time
      var s = hm(e.time);
      if (s !== null) out.push({ prayer: "special", kind: "special", title: e.title, secs: s });
    });
    return out.sort(function (x, y) { return x.secs - y.secs; });
  }

  /** The next event after `nowSecs`, rolling over to tomorrow's first event after the last one today. */
  function nextEvent(today, tomorrow, nowSecs) {
    var ev = events(today), i;
    for (i = 0; i < ev.length; i++) if (ev[i].secs > nowSecs) return { prayer: ev[i].prayer, kind: ev[i].kind, title: ev[i].title, inSecs: ev[i].secs - nowSecs, tomorrow: false };
    var first = events(tomorrow)[0];
    return first ? { prayer: first.prayer, kind: first.kind, title: first.title, inSecs: DAY - nowSecs + first.secs, tomorrow: true } : null;
  }

  /** The prayer whose time it currently is (adhan passed, before the next one); sunrise is not a prayer. */
  function currentPrayer(today, nowSecs) {
    var cur = null;
    ORDER.forEach(function (p) { var t = today && today[p], a = t ? hm(t.adhan) : null; if (a !== null && a <= nowSecs) cur = p; });
    return cur === "sunrise" ? null : cur;
  }

  function formatCountdown(secs) {
    secs = Math.max(0, Math.floor(secs));
    var h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
    return h > 0 ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
  }

  function fmtTime(hhmm, h12, lg) {
    var m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm || "");
    if (!m) return "";
    if (!h12) return hhmm;
    try {
      return clean(new Intl.DateTimeFormat(lg + "-u-nu-latn", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }).format(new Date(Date.UTC(2000, 0, 1, +m[1], +m[2]))));
    } catch (e) { return (+m[1] % 12 || 12) + ":" + m[2] + " " + (+m[1] >= 12 ? "PM" : "AM"); }
  }
  function clockText(ms, tz, lg, h12) {
    try { return clean(new Intl.DateTimeFormat(lg + "-u-nu-latn", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: h12, hourCycle: h12 ? undefined : "h23", timeZone: tz }).format(new Date(ms))); }
    catch (e) { return ""; }
  }
  function gregorian(ms, tz, lg) {
    try { return clean(new Intl.DateTimeFormat(lg + "-u-nu-latn", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(new Date(ms))); } catch (e) { return ""; }
  }
  function hijri(ms, tz, lg) {
    try { return clean(new Intl.DateTimeFormat(lg + "-u-ca-islamic-umalqura-nu-latn", { day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(new Date(ms))); } catch (e) { return ""; }
  }

  /** "$1,250" / "$12.50": the currency's short symbol (from English, so Arabic shows "$", not "US$") plus the amount in the language's grouping with Latin digits. */
  function money(cents, currency, lg) {
    try {
      var cur = currency || "USD", fr = cents % 100 === 0 ? 0 : 2;
      var sym = new Intl.NumberFormat("en", { style: "currency", currency: cur, currencyDisplay: "narrowSymbol" }).formatToParts(0).filter(function (p) { return p.type === "currency"; })[0].value;
      return clean(sym + new Intl.NumberFormat(lg + "-u-nu-latn", { minimumFractionDigits: fr, maximumFractionDigits: fr }).format(cents / 100));
    } catch (e) { return (cents / 100).toFixed(2) + " " + currency; }
  }
  /** Percent of the goal reached, whole number clamped to 0..100; null for a campaign without a goal. */
  function percent(c) { return c && c.goalCents > 0 ? Math.max(0, Math.min(100, Math.floor((c.raisedCents * 100) / c.goalCents))) : null; }
  /** One campaign at a time, rotating every 10 s like announcements. */
  function pickCampaign(list, ms) { return list && list.length ? list[Math.floor(ms / ROTATE_MS) % list.length] : null; }

  /** Urgent announcements pre-empt normal ones; the shown one rotates every 10 s (deterministic in time). */
  function pickAnnouncement(list, ms) {
    if (!list || !list.length) return null;
    var urgent = list.filter(function (a) { return a.priority === "urgent"; });
    var pool = urgent.length ? urgent : list;
    return pool[Math.floor(ms / ROTATE_MS) % pool.length];
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { T: T, lang: lang, hm: hm, addDays: addDays, localNow: localNow, events: events, nextEvent: nextEvent, currentPrayer: currentPrayer,
      formatCountdown: formatCountdown, money: money, percent: percent, pickCampaign: pickCampaign, fmtTime: fmtTime, clockText: clockText, gregorian: gregorian, hijri: hijri, pickAnnouncement: pickAnnouncement, mount: mount };
    return;
  }

  function el(doc, parent, tag, role, cls) {
    var e = doc.createElement(tag);
    if (role) e.setAttribute("data-role", role);
    if (cls) e.className = cls;
    parent.appendChild(e);
    return e;
  }

  /**
   * Builds the screen in `root` and keeps it live. Every dynamic value goes in via textContent (never innerHTML).
   * `o` lets tests inject fetch/now/storage/timers: { slug, lang, format, base, doc, fetch, now, storage, setInterval, clearInterval }.
   */
  function mount(root, o) {
    var doc = o.doc || document, lg = lang(o.lang), L = T[lg], h12 = o.format !== "24", currency = /^[A-Z]{3}$/.test(o.currency || "") ? o.currency : "USD";
    var now = o.now || Date.now, base = (o.base || "") + "/v1/public/masjids/" + encodeURIComponent(o.slug);
    var storage = o.storage, key = "masjid-display:" + o.slug;
    var st = { tz: null, name: "", days: {}, anns: [], camps: [], offline: false, notFound: false, shownDate: null, dirty: false };
    /** A day as the player stores it: the times map, plus `jumuah` (an array) on Fridays. */
    function dayOf(v) { var d = Object.assign({}, v.times); if (v.jumuah && v.jumuah.length) d.jumuah = v.jumuah; if (v.special && v.special.length) d.special = v.special; return d; }
    var timers = [];

    root.textContent = "";
    var wrap = el(doc, root, "div", "root", "d");
    wrap.setAttribute("dir", L.dir); wrap.setAttribute("lang", lg);
    var head = el(doc, wrap, "header"), nameEl = el(doc, head, "h1", "name"), dates = el(doc, head, "div", null, "dates");
    var dateEl = el(doc, dates, "span", "date"), hijriEl = el(doc, dates, "span", "hijri");
    var hero = el(doc, wrap, "section", null, "hero"), clock = el(doc, hero, "div", "clock", "clock");
    var nextBox = el(doc, hero, "div", null, "next"), nextLabel = el(doc, nextBox, "div", "nextlabel"), countdown = el(doc, nextBox, "div", "countdown", "count");
    var table = el(doc, wrap, "table", "table"), tbody;
    // Fundraising thermometer: one active campaign at a time (rotating), with a progress bar. Hidden when there is none.
    var campBox = el(doc, wrap, "div", "camp", "camp"), campName = el(doc, campBox, "strong", "campname"), bar = el(doc, campBox, "div", "campbar", "bar"), fill = el(doc, bar, "div", null, "fill"), campText = el(doc, campBox, "span", "camptext");
    bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100");
    var annBox = el(doc, wrap, "aside", "ann", "ann"), annTitle = el(doc, annBox, "strong", "anntitle"), annBody = el(doc, annBox, "p", "annbody");
    var offline = el(doc, wrap, "div", "offline", "offline");
    nameEl.textContent = L.loading;
    annBox.hidden = true; offline.hidden = true; campBox.hidden = true;

    try { var c = JSON.parse(storage && storage.getItem(key)); if (c && c.days) { st.tz = c.tz; st.name = c.name; st.days = c.days; st.anns = c.anns || []; st.camps = c.camps || []; } } catch (e) { /* no cache yet */ }

    function save(today) {
      var keep = {}, min = addDays(today, -1);
      Object.keys(st.days).forEach(function (d) { if (d >= min) keep[d] = st.days[d]; });
      st.days = keep;
      try { storage && storage.setItem(key, JSON.stringify({ tz: st.tz, name: st.name, days: st.days, anns: st.anns, camps: st.camps, savedAt: now() })); } catch (e) { /* storage full or blocked */ }
    }
    function getJson(path) {
      return o.fetch(base + path).then(function (r) {
        if (r.status === 404) { var e = new Error("nf"); e.notFound = true; throw e; }
        if (!r.ok) throw new Error("http " + r.status);
        return r.json();
      });
    }
    /** Today (as the server sees it), tomorrow always, and the rest of the week only when missing. */
    function refresh() {
      return getJson("/times").then(function (first) {
        st.tz = first.timeZone; st.name = first.masjid; st.days[first.date] = dayOf(first);
        var jobs = [];
        for (var i = 1; i < OFFLINE_DAYS; i++) (function (d) {
          if (i === 1 || !st.days[d]) jobs.push(getJson("/times?date=" + d).then(function (v) { st.days[d] = dayOf(v); }, function () { /* try again next refresh */ }));
        })(addDays(first.date, i));
        return Promise.all(jobs).then(function () { return first.date; });
      }).then(function (today) {
        // Announcements and campaigns are extras: if either fails the last known list stays and the prayer times are never affected.
        var extras = [
          getJson("/announcements").then(function (r) { st.anns = r.announcements; }, function () { /* keep the last list */ }),
          getJson("/campaigns").then(function (r) { st.camps = Array.isArray(r.campaigns) ? r.campaigns : []; }, function () { /* keep the last list */ }),
        ];
        return Promise.all(extras).then(function () { save(today); });
      }).then(function () { st.offline = false; st.notFound = false; st.dirty = true; tick(); },
              function (e) { if (e && e.notFound) st.notFound = true; else st.offline = true; tick(); });
    }

    function renderTable(day) {
      var any = ORDER.some(function (p) { return day && day[p] && day[p].iqamah; });
      table.textContent = "";
      var thead = el(doc, table, "thead"), tr = el(doc, thead, "tr");
      [L.prayer, L.adhan].concat(any ? [L.iqamah] : []).forEach(function (h) { el(doc, tr, "th").textContent = h; });
      tbody = el(doc, table, "tbody");
      ORDER.forEach(function (p) {
        var t = day && day[p];
        var row = el(doc, tbody, "tr"); row.setAttribute("data-prayer", p);
        el(doc, row, "td").textContent = L.names[p];
        el(doc, row, "td").textContent = t ? fmtTime(t.adhan, h12, lg) : "-";
        if (any) el(doc, row, "td").textContent = t && t.iqamah && p !== "sunrise" ? fmtTime(t.iqamah, h12, lg) : "";
      });
      st.rows = ORDER.length + (day && Array.isArray(day.jumuah) ? day.jumuah.length : 0) + (day && Array.isArray(day.special) ? day.special.length : 0);
      wrap.style.setProperty("--n", String(st.rows));
      (day && Array.isArray(day.jumuah) ? day.jumuah : []).forEach(function (s, i) { // Fridays: one row per khutbah slot
        var row = el(doc, tbody, "tr", null, "jumuah"); row.setAttribute("data-prayer", "jumuah-" + i);
        var who = [s.khateeb, s.language].filter(Boolean).join(" · ");
        el(doc, row, "td").textContent = L.names.jumuah + (who ? " (" + who + ")" : "");
        el(doc, row, "td").textContent = fmtTime(s.khutbah, h12, lg);
        if (any) el(doc, row, "td").textContent = s.iqamah ? fmtTime(s.iqamah, h12, lg) : "";
      });
      (day && Array.isArray(day.special) ? day.special : []).forEach(function (e, i) { // special prayers today
        var row = el(doc, tbody, "tr", null, "jumuah"); row.setAttribute("data-prayer", "special-" + i);
        el(doc, row, "td").textContent = e.title + (e.note ? " (" + e.note + ")" : "");
        el(doc, row, "td").textContent = fmtTime(e.time, h12, lg);
        if (any) el(doc, row, "td").textContent = "";
      });
    }

    function tick() {
      var ms = now();
      offline.hidden = !st.offline; offline.textContent = st.offline ? L.offline : "";
      if (st.notFound) { nameEl.textContent = L.notFound; return; }
      if (!st.tz) return;
      nameEl.textContent = st.name;
      var ln = localNow(st.tz, ms), today = st.days[ln.date], tomorrow = st.days[addDays(ln.date, 1)];
      clock.textContent = clockText(ms, st.tz, lg, h12);
      dateEl.textContent = gregorian(ms, st.tz, lg); hijriEl.textContent = hijri(ms, st.tz, lg);
      var prev = st.shownDate;
      if (prev !== ln.date || st.dirty) { // new data, or the masjid's calendar day rolled over
        st.shownDate = ln.date; st.dirty = false; renderTable(today);
        if (prev !== null && prev !== ln.date) refresh(); // only a real day change refreshes; never from a refresh itself
      }
      var nx = today ? nextEvent(today, tomorrow, ln.secs) : null, cur = today ? currentPrayer(today, ln.secs) : null;
      nextLabel.textContent = nx ? (nx.kind === "iqamah" ? L.iqamahIn + " " + L.names[nx.prayer] : nx.kind === "sunrise" ? L.sunriseIn + " " + L.names[nx.prayer] : nx.kind === "khutbah" ? L.khutbahIn + " " + L.names.jumuah : nx.kind === "special" ? L.until.replace("{t}", nx.title) : L.adhanIn + " " + L.names[nx.prayer]) : "";
      countdown.textContent = nx ? formatCountdown(nx.inSecs) : "--:--";
      ORDER.forEach(function (p) {
        var r = tbody && tbody.querySelector('[data-prayer="' + p + '"]');
        if (r) { r.className = p === cur ? "current" : ""; }
      });
      var cp = pickCampaign(st.camps, ms), pct = percent(cp);
      campBox.hidden = !cp;
      if (st.rows) wrap.style.setProperty("--n", String(st.rows + (cp ? 2.5 : 0))); // the strip takes room: shrink the table text by the height it uses
      if (cp) {
        campName.textContent = cp.name;
        // Inside a right-to-left sentence each amount is isolated left-to-right, or "$50,000" can flip into "50,000$".
        var iso = function (s) { return L.dir === "rtl" ? "\u2066" + s + "\u2069" : s; };
        var shownRaised = iso(money(cp.raisedCents, currency, lg));
        campText.textContent = pct === null ? L.campRaised.replace("{raised}", shownRaised) : pct + "% · " + L.campOf.replace("{raised}", shownRaised).replace("{goal}", iso(money(cp.goalCents, currency, lg)));
        bar.hidden = pct === null;
        fill.style.width = (pct || 0) + "%";
        bar.setAttribute("aria-valuenow", String(pct || 0)); bar.setAttribute("aria-label", cp.name);
      }
      var a = pickAnnouncement(st.anns, ms);
      annBox.hidden = !a;
      if (a) {
        annBox.className = "ann" + (a.priority === "urgent" ? " urgent" : "");
        annTitle.textContent = ""; // the title is user text of unknown direction: isolate it so it cannot scramble the label next to it
        if (a.priority === "urgent") annTitle.appendChild(doc.createTextNode(L.urgent + ": "));
        var bt = doc.createElement("bdi"); bt.textContent = a.title; annTitle.appendChild(bt);
        annBody.textContent = ""; var bb = doc.createElement("bdi"); bb.textContent = a.body || ""; annBody.appendChild(bb);
      }
    }

    var set = o.setInterval || setInterval, clear = o.clearInterval || clearInterval;
    tick();
    var first = refresh();
    timers.push(set(tick, 1000));
    timers.push(set(function () { refresh(); }, 10 * 60 * 1000));
    timers.push(set(function () { if (st.offline) refresh(); }, 60 * 1000)); // retry quickly while offline
    return { tick: tick, refresh: refresh, ready: first, state: st, stop: function () { timers.forEach(function (t) { clear(t); }); } };
  }

  // Browser entry: /display/<slug>?lang=ar&format=24
  var slug = (/^\/display\/([a-z0-9-]+)\/?$/.exec(location.pathname) || [])[1];
  var q = new URLSearchParams(location.search);
  var root = document.getElementById("app");
  if (slug && root) {
    document.documentElement.lang = lang(q.get("lang") || document.documentElement.lang);
    document.documentElement.dir = T[lang(q.get("lang") || document.documentElement.lang)].dir;
    mount(root, { slug: slug, lang: q.get("lang") || document.documentElement.lang, format: q.get("format"), currency: q.get("currency"), fetch: window.fetch.bind(window), storage: window.localStorage });
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/display/sw.js", { scope: "/display/" }).catch(function () { /* the page still works online */ });
  }
})();
