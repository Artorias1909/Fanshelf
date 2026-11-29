"use strict";
// Extension translations. The language comes from the Fanshelf settings.
(function (global) {
  const STRINGS = {
    de: {
      "btn.save": "In Fanshelf speichern", "btn.saved": "Gespeichert", "btn.savedTitle": "Erneut herunterladen",
      "btn.update": "Aktualisieren (+{n} Kap.)", "btn.retry": "Nochmal versuchen", "btn.open": "Öffnen",
      "btn.hide": "Ausblenden", "btn.work": "Lade Werk …", "btn.chapter": "Kapitel {n} von {total}",
      "btn.storing": "Speichere …", "btn.series": "Lade Serien-Infos …", "btn.done": "Fertig!", "btn.eta": "noch ca. {t}", "btn.parsing": "Verarbeite …",
      "btn.serverOld": "Fanshelf-Server veraltet",
      "err.server_old": "Server-Version {v} ist zu alt (nötig: {min}). Im Fanshelf-Ordner ./install.sh ausführen.",
      "p.serverOld": "Server {v} veraltet – ./install.sh ausführen",
      "btn.queued": "In Warteschlange · Platz {n}", "msg.queued": "Startet automatisch, sobald die Downloads davor fertig sind.",
      "q.headActive": "Warteschlange · {running} aktiv · {queued} wartend", "q.headIdle": "Warteschlange · {n} erledigt",
      "q.sub.queued": "wartet · Platz {pos}", "q.sub.running": "{step}", "q.sub.done": "gespeichert · {chapters} Kapitel",
      "q.sub.error": "{err}", "q.sub.skipped": "{reason}",
      "q.step.start": "startet …", "q.step.work": "lade Werk …", "q.step.chapter": "Kapitel {n} von {total}",
      "q.step.series": "lade Serien-Infos …", "q.step.storing": "speichere …",
      "q.reason.exists": "übersprungen – schon in der Bibliothek", "q.reason.linked": "übersprungen – schon von der anderen Seite gespeichert",
      "q.remove": "Aus der Warteschlange nehmen", "q.retry": "Nochmal versuchen", "q.open": "In Fanshelf öffnen",
      "q.cancelAll": "Wartende abbrechen", "q.clear": "Erledigte entfernen",
      "bulk.author": "Alle Geschichten von {name}", "bulk.series": "Ganze Serie laden",
      "bulk.scan": "Suche Geschichten … Seite {page}/{pages}", "bulk.scanOne": "Suche Geschichten …",
      "bulk.found": "{total} gefunden · {new} neu · {upd} mit neuen Kapiteln · {have} aktuell",
      "bulk.add": "{n} zur Warteschlange", "bulk.none": "Alles schon gespeichert", "bulk.added": "{n} Geschichten eingereiht",
      "bulk.noneFound": "Keine Geschichten gefunden", "bulk.rescan": "Neu scannen",
      "n.pairTitle": "Fanshelf: neue Verbindung bestätigen",
      "n.pairMsg": "Ein Fanshelf-Server unter {server} möchte sich verbinden. Klick hier, um zu bestätigen oder abzulehnen.",
      "p.pairAsk": "Ein anderer Fanshelf-Server ({server}) möchte die Verbindung übernehmen (bisher: {old}). Nur bestätigen, wenn du das warst – z. B. nach einem Portwechsel.",
      "p.pairYes": "Verbinden", "p.pairNo": "Ablehnen",
      "n.cfTitle": "Fanshelf: {site} möchte eine Bestätigung",
      "n.cfMsg": "Cloudflare will prüfen, ob du ein Mensch bist. Klick hier und bestätige im Tab – der Download läuft danach von selbst weiter.",
      "btn.cloudflare": "Cloudflare-Prüfung – lade die Seite neu (Versuch {attempt}/{max}) …",
      "btn.cloudflareUser": "Bitte die Cloudflare-Prüfung im neuen Tab bestätigen …",
      "q.step.cloudflare": "Cloudflare – lade neu, Versuch {attempt}/{max}", "q.step.cloudflare_user": "wartet auf deine Cloudflare-Bestätigung",
      "n.bulkTitle": "Fanshelf: Sammel-Download fertig", "n.bulkMsg": "{saved} gespeichert · {skipped} übersprungen · {errors} Fehler",
      "p.queue": "Warteschlange: {running} läuft · {queued} wartend",
      "err.error": "Unbekannter Fehler",
      "msg.created": "{n} Kapitel gespeichert", "msg.new": "+{n} neue Kapitel", "msg.updated": "Aktualisiert",
      "msg.kept": "Verknüpft – die gespeicherte Fassung von {site} ist länger und bleibt.",
      "btn.savedOther": "Schon gespeichert ({site})", "btn.updateFrom": "Von {site} aktualisieren (+{n} Kap.)",
      "match.linked": "Gespeichert von {site} – als dieselbe Geschichte erkannt.",
      "match.maybe": "Vielleicht schon gespeichert: „{title}“ von {author} ({site})",
      "match.link": "Ist dieselbe", "match.saveAnyway": "Trotzdem separat speichern",
      "err.login": "Diese Arbeit ist nur für eingeloggte Nutzer – bitte bei AO3 einloggen.",
      "err.unreadable": "Arbeit nicht lesbar (gelöscht, versteckt oder Fehlerseite).",
      "err.cloudflare": "Cloudflare-Prüfung ließ sich nicht lösen – öffne die Seite einmal von Hand und versuch es nochmal.",
      "err.not_found": "Geschichte nicht gefunden.", "err.rate_limit": "Zu viele Anfragen – bitte später nochmal.",
      "err.server": "Fanshelf nicht erreichbar.",
      "lbl.summary": "Kapitelzusammenfassung", "lbl.notes": "Anmerkungen", "lbl.endNotes": "Anmerkungen am Kapitelende",
      "lbl.workNotes": "Anmerkungen zum Werk", "lbl.workEndNotes": "Anmerkungen zum Werk (Ende)", "lbl.chapter": "Kapitel",
      "n.newTitle": "Neue Kapitel: {title}", "n.newMsg": "+{n} Kapitel – gespeichert in Fanshelf",
      "n.searchTitle": "Fanshelf: neue Vorschläge ({n})", "n.searchMsg": "Gemerkte Suche „{name}“: {n} neue Geschichten – klicken zum Ansehen",
      "n.availMsg": "+{n} Kapitel online verfügbar", "n.manyTitle": "Fanshelf: {n} Geschichten aktualisiert",
      "n.manyMsg": "{titles}",
      "p.connected": "Verbunden mit {server}", "p.notConnected": "Nicht verbunden",
      "p.howto": "Starte Fanshelf und öffne die Bibliothek (http://127.0.0.1:7341) einmal in diesem Browser – die Erweiterung verbindet sich dann automatisch.",
      "p.lastRun": "Letzte Prüfung: {ago}", "p.never": "Noch keine Prüfung", "p.stats": "{checked} geprüft · {updated} Updates · {errors} Fehler",
      "p.running": "Prüfe gerade … ({done}/{total})", "p.crawlOff": "Crawler ist in den Einstellungen ausgeschaltet.",
      "p.due": "{n} Geschichten fällig", "p.paused": "Pausiert bis {time}: {site}",
      "p.checkNow": "Jetzt prüfen", "p.openLib": "Bibliothek öffnen",
      "ago.now": "gerade eben", "ago.min": "vor {n} Min.", "ago.h": "vor {n} Std.", "ago.d": "vor {n} Tagen",
    },
    en: {
      "btn.save": "Save to Fanshelf", "btn.saved": "Saved", "btn.savedTitle": "Download again",
      "btn.update": "Update (+{n} ch.)", "btn.retry": "Try again", "btn.open": "Open",
      "btn.hide": "Hide", "btn.work": "Loading work …", "btn.chapter": "Chapter {n} of {total}",
      "btn.storing": "Saving …", "btn.series": "Loading series info …", "btn.done": "Done!", "btn.eta": "about {t} left", "btn.parsing": "Processing …",
      "btn.serverOld": "Fanshelf server outdated",
      "err.server_old": "Server version {v} is too old (needs {min}). Run ./install.sh in the Fanshelf folder.",
      "p.serverOld": "Server {v} outdated – run ./install.sh",
      "btn.queued": "Queued · position {n}", "msg.queued": "Starts automatically once the downloads before it are done.",
      "q.headActive": "Queue · {running} running · {queued} waiting", "q.headIdle": "Queue · {n} finished",
      "q.sub.queued": "waiting · position {pos}", "q.sub.running": "{step}", "q.sub.done": "saved · {chapters} chapters",
      "q.sub.error": "{err}", "q.sub.skipped": "{reason}",
      "q.step.start": "starting …", "q.step.work": "loading work …", "q.step.chapter": "chapter {n} of {total}",
      "q.step.series": "loading series info …", "q.step.storing": "saving …",
      "q.reason.exists": "skipped – already in the library", "q.reason.linked": "skipped – already saved from the other site",
      "q.remove": "Remove from queue", "q.retry": "Try again", "q.open": "Open in Fanshelf",
      "q.cancelAll": "Cancel waiting", "q.clear": "Clear finished",
      "bulk.author": "All stories by {name}", "bulk.series": "Download whole series",
      "bulk.scan": "Looking for stories … page {page}/{pages}", "bulk.scanOne": "Looking for stories …",
      "bulk.found": "{total} found · {new} new · {upd} with new chapters · {have} up to date",
      "bulk.add": "Queue {n}", "bulk.none": "Everything already saved", "bulk.added": "{n} stories queued",
      "bulk.noneFound": "No stories found", "bulk.rescan": "Scan again",
      "n.pairTitle": "Fanshelf: confirm new connection",
      "n.pairMsg": "A Fanshelf server at {server} wants to connect. Click here to confirm or decline.",
      "p.pairAsk": "Another Fanshelf server ({server}) wants to take over the connection (currently: {old}). Only confirm if that was you – e.g. after changing the port.",
      "p.pairYes": "Connect", "p.pairNo": "Decline",
      "n.cfTitle": "Fanshelf: {site} needs a confirmation",
      "n.cfMsg": "Cloudflare wants to check that you are human. Click here and confirm in the tab – the download then continues on its own.",
      "btn.cloudflare": "Cloudflare check – reloading the page (attempt {attempt}/{max}) …",
      "btn.cloudflareUser": "Please confirm the Cloudflare check in the new tab …",
      "q.step.cloudflare": "Cloudflare – reloading, attempt {attempt}/{max}", "q.step.cloudflare_user": "waiting for your Cloudflare confirmation",
      "n.bulkTitle": "Fanshelf: bulk download finished", "n.bulkMsg": "{saved} saved · {skipped} skipped · {errors} errors",
      "p.queue": "Queue: {running} running · {queued} waiting",
      "err.error": "Unknown error",
      "msg.created": "{n} chapters saved", "msg.new": "+{n} new chapters", "msg.updated": "Updated",
      "msg.kept": "Linked – the stored version from {site} is longer and is kept.",
      "btn.savedOther": "Already saved ({site})", "btn.updateFrom": "Update from {site} (+{n} ch.)",
      "match.linked": "Saved from {site} – recognized as the same story.",
      "match.maybe": "Possibly already saved: “{title}” by {author} ({site})",
      "match.link": "Same story", "match.saveAnyway": "Save separately anyway",
      "err.login": "This work is for registered users only – please log in to AO3.",
      "err.unreadable": "Work not readable (deleted, hidden or error page).",
      "err.cloudflare": "Cloudflare check could not be solved – open the site once by hand and try again.",
      "err.not_found": "Story not found.", "err.rate_limit": "Too many requests – please try again later.",
      "err.server": "Fanshelf not reachable.",
      "lbl.summary": "Chapter summary", "lbl.notes": "Notes", "lbl.endNotes": "End notes",
      "lbl.workNotes": "Work notes", "lbl.workEndNotes": "Work end notes", "lbl.chapter": "Chapter",
      "n.newTitle": "New chapters: {title}", "n.newMsg": "+{n} chapters – saved to Fanshelf",
      "n.searchTitle": "Fanshelf: new suggestions ({n})", "n.searchMsg": "Saved search “{name}”: {n} new stories – click to see them",
      "n.availMsg": "+{n} chapters available online", "n.manyTitle": "Fanshelf: {n} stories updated",
      "n.manyMsg": "{titles}",
      "p.connected": "Connected to {server}", "p.notConnected": "Not connected",
      "p.howto": "Start Fanshelf and open the library (http://127.0.0.1:7341) once in this browser – the extension then connects automatically.",
      "p.lastRun": "Last check: {ago}", "p.never": "No check yet", "p.stats": "{checked} checked · {updated} updates · {errors} errors",
      "p.running": "Checking … ({done}/{total})", "p.crawlOff": "The crawler is turned off in the settings.",
      "p.due": "{n} stories due", "p.paused": "Paused until {time}: {site}",
      "p.checkNow": "Check now", "p.openLib": "Open library",
      "ago.now": "just now", "ago.min": "{n} min ago", "ago.h": "{n} h ago", "ago.d": "{n} days ago",
    },
  };

  function make(lang) {
    const dict = STRINGS[lang] || STRINGS.de;
    const t = (key, params) => {
      let s = dict[key] ?? STRINGS.de[key] ?? key;
      for (const [k, v] of Object.entries(params || {})) s = s.split(`{${k}}`).join(String(v));
      return s;
    };
    t.lang = STRINGS[lang] ? lang : "de";
    t.labels = { summary: t("lbl.summary"), notes: t("lbl.notes"), endNotes: t("lbl.endNotes"),
      workNotes: t("lbl.workNotes"), workEndNotes: t("lbl.workEndNotes"), chapter: t("lbl.chapter") };
    t.ago = ts => {
      const s = Math.max(0, Date.now() / 1000 - ts);
      if (s < 60) return t("ago.now");
      if (s < 3600) return t("ago.min", { n: Math.floor(s / 60) });
      if (s < 86400) return t("ago.h", { n: Math.floor(s / 3600) });
      return t("ago.d", { n: Math.floor(s / 86400) });
    };
    return t;
  }

  global.FanshelfI18n = { make, languages: Object.keys(STRINGS) };
})(typeof window !== "undefined" ? window : globalThis);
