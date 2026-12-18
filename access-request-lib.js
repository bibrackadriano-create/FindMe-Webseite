// FindMe Zugangs-Anfrage – gemeinsame Logik der Webseite.
//
// Sicherheit in Kürze:
// - Anfrage nur nach Google-Anmeldung mit bestätigter E-Mail.
//   Die E-Mail kommt aus dem Google-Konto, nie aus einem freien
//   Feld – niemand kann für eine fremde Adresse anfragen und
//   kein Passwort wird an FindMe geschickt.
// - Dokumentname ist die eigene uid: "accessRequests/{uid}".
//   Pro Konto gibt es nur eine Anfrage (kein Spam mit vielen
//   Anfragen aus einem Konto).
// - Beta-Plätze: "config/access" {limit, taken, approved, updatedAtMs} ist
//   ein reiner Zahlen-Zähler (keine Namen/E-Mails) und darf von
//   allen gelesen werden, damit die Seite live zeigt, wie viele
//   Leute schon angefragt haben und wie viele Plätze frei sind.
//   Standard-Limit ist 50; nur der Admin darf das Limit ändern
//   (z. B. später 100) oder den Stand korrigieren. "taken" zählt
//   verschiedene Leute, die eine Anfrage gesendet haben,
//   "approved" zählt die schon genehmigten Leute (pflegt der
//   Admin beim Genehmigen / in der Konsole). Eine
//   erste Anfrage nimmt in DERSELBEN Transaktion einen Platz
//   (taken + 1) – ist das Limit erreicht, wird nichts gesendet.
//   Eine erneute Anfrage nach Ablehnung/Ablauf zählt nicht
//   doppelt, weil die Person schon mitgezählt ist. Die
//   Firestore-Regeln erzwingen genau das noch einmal auf dem
//   Server, damit auch ein fremdes Programm das Limit nicht
//   umgehen kann (siehe Firestore-Regeln-Zugang-Anfrage.txt).
// - Der Zugangscode selbst wird NIE in der Anfrage gespeichert
//   und nie auf der Webseite gezeigt. Nach Genehmigung kommt er
//   persönlich per WhatsApp oder E-Mail (keine automatische
//   Mail – dafür bräuchte es einen Server mit Zahlungsmethode).

export const REQUEST_DAYS = 14;
export const NAME_MAX = 60;
export const MESSAGE_MAX = 240;
export const DEFAULT_LIMIT = 50;
// Beta-Regeln (beta-regeln.html): Version + Stand der Zustimmung.
// Muss in invite-lib.js, beta-regeln.html und den Firestore-
// Regeln gleich sein – Tests prüfen das.
export const TERMS_VERSION = "1.0";
export const TERMS_DATE = "18. Dezember 2026";
export const LIMIT_MAX = 10000;

// E-Mail-Vergleiche immer ohne Groß-/Kleinschreibung und Leerzeichen.
export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

// Freitext säubern und hart kürzen (Regeln prüfen dieselben Längen).
export function cleanText(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

// Anfrage-Dokument bauen. Wirft, wenn kein Konto mit bestätigter
// E-Mail angemeldet ist oder die Beta-Regeln nicht per Häkchen
// akzeptiert wurden – die Seite zeigt das ehrlich an. Version und
// Zeitpunkt der Zustimmung werden mitgespeichert.
export function buildRequest(user,
                             { name = "", message = "",
                               termsAccepted = false } = {},
                             now = Date.now()) {
  if (!user || !user.uid || !normalizeEmail(user.email)) {
    throw new Error("Google-Anmeldung nötig");
  }
  if (user.emailVerified !== true) {
    throw new Error("E-Mail nicht bestätigt");
  }
  if (termsAccepted !== true) {
    throw new Error("Beta-Regeln nicht akzeptiert");
  }
  return {
    uid: user.uid,
    email: normalizeEmail(user.email),
    name: cleanText(name, NAME_MAX),
    message: cleanText(message, MESSAGE_MAX),
    status: "offen",
    createdAtMs: now,
    expiresAtMs: now + REQUEST_DAYS * 24 * 60 * 60 * 1000,
    decidedAtMs: 0,
    inviteHash: "",
    termsVersion: TERMS_VERSION,
    termsAcceptedAtMs: now,
  };
}

// Reine Zustands-Entscheidung (auch für Tests ohne Firebase).
// Rückgabe: "keine" | "offen" | "genehmigt" | "abgelehnt" | "abgelaufen"
export function requestState(req, now = Date.now()) {
  if (!req) return "keine";
  if (!["offen", "genehmigt", "abgelehnt"].includes(req.status)) {
    return "keine";
  }
  // Nur eine offene Anfrage läuft ab. Genehmigt/abgelehnt bleibt
  // als Ergebnis stehen, bis eine neue Anfrage sie ersetzt.
  if (req.status === "offen" && Number(req.expiresAtMs) < now) {
    return "abgelaufen";
  }
  return req.status;
}

// Darf (wieder) gesendet werden? Nur ohne Anfrage oder wenn die
// alte abgelehnt/abgelaufen ist – genau wie in den Regeln.
export function canSubmit(req, now = Date.now()) {
  return ["keine", "abgelehnt", "abgelaufen"].includes(requestState(req, now));
}

// --- Beta-Plätze (config/access) ---

function cleanCount(value, fallback) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > LIMIT_MAX) return fallback;
  return n;
}

// Zähler-Dokument in sichere Zahlen verwandeln. Fehlt das
// Dokument noch (null), gilt der Standard: Limit 50, 0 vergeben.
// Kaputte Werte fallen auf den Standard zurück statt die Seite
// mit NaN oder negativen Plätzen kaputt zu zeigen.
export function normalizeAccessConfig(data) {
  const exists = !!data && typeof data === "object";
  const limit = exists ? cleanCount(data.limit, DEFAULT_LIMIT)
    : DEFAULT_LIMIT;
  const taken = exists ? cleanCount(data.taken, 0) : 0;
  const approved = exists ? cleanCount(data.approved, 0) : 0;
  const free = Math.max(limit - taken, 0);
  return { limit, taken, approved, free, full: free <= 0, exists };
}

// Ehrlicher Voll-Text: Es gibt KEINE automatische Warteliste und
// keine Benachrichtigung – wer zu spät kommt, muss später selbst
// wieder schauen. Später kann das Limit steigen (z. B. auf 100).
export function fullText(cfg) {
  const c = normalizeAccessConfig(cfg);
  return "Die Beta ist voll: " + c.taken + " von " + c.limit +
    " Plätzen sind vergeben. Du kannst gerade keine neue Anfrage " +
    "senden und stehst auch nicht automatisch auf einer " +
    "Warteliste – es kommt keine Benachrichtigung. Schau später " +
    "wieder vorbei: Es werden später mehr Plätze frei, wenn das " +
    "Limit erhöht wird.";
}

export function placesText(cfg) {
  const c = normalizeAccessConfig(cfg);
  if (c.full) return fullText(c);
  return c.taken + (c.taken === 1
      ? " Person hat schon angefragt. "
      : " Leute haben schon angefragt. ") +
    "Von " + c.limit + " Beta-Plätzen " +
    (c.free === 1 ? "ist noch 1 frei." : "sind noch " + c.free + " frei.");
}

// Darf diese Person trotz vollem Limit senden? Nur, wenn ihre
// alte Anfrage abgelehnt/abgelaufen ist: Sie ist im Zähler schon
// mitgezählt und nimmt keinen zweiten Platz.
export function canSubmitWithLimit(req, cfg, now = Date.now()) {
  if (!canSubmit(req, now)) return false;
  if (!normalizeAccessConfig(cfg).full) return true;
  return !!req;
}

export const STATUS_TEXT = {
  keine: "Noch keine Anfrage gesendet. Melde dich oben mit Google an " +
    "und sende dann deine Anfrage.",
  offen: "Deine Anfrage ist offen und wird geprüft. Du musst nichts " +
    "weiter tun. Wenn sie genehmigt wird, bekommst du deinen " +
    "persönlichen Code per WhatsApp oder E-Mail geschickt – " +
    "eine automatische E-Mail gibt es nicht.",
  genehmigt: "Genehmigt! Dein persönlicher Code wird dir per WhatsApp " +
    "oder E-Mail geschickt (keine automatische E-Mail). Er ist an " +
    "diese E-Mail gebunden, geht nur einmal und wird auf der " +
    "Einladungs-Seite eingelöst. Der Code steht aus " +
    "Sicherheitsgründen nicht auf dieser Seite.",
  abgelehnt: "Diese Anfrage wurde nicht genehmigt. Du kannst oben " +
    "eine neue Anfrage senden.",
  abgelaufen: "Deine Anfrage ist nach 14 Tagen abgelaufen. Du kannst " +
    "oben eine neue Anfrage senden.",
};

// Fehler ehrlich unterscheiden statt alles gleich zu nennen.
// Wichtig: Sind die Firestore-Regeln für Anfragen noch nicht
// veröffentlicht, antwortet der Server mit "permission-denied".
// Das zeigt die Seite als „noch nicht freigeschaltet“ – nicht als
// kaputt und nicht so, als wäre etwas gesendet worden.
export function errorState(error) {
  const code = String((error && error.code) || "");
  if (code.includes("unavailable") || code.includes("network") ||
      code.includes("deadline-exceeded") || code.includes("cancelled") ||
      code.includes("aborted")) return "netzwerk";
  if (code.includes("permission-denied") ||
      code.includes("unauthenticated")) return "nicht-freigegeben";
  return "unbekannt";
}

export const ERROR_TEXT = {
  netzwerk: "Keine Verbindung. Deine Anfrage wurde nicht gesendet. " +
    "Prüfe dein Internet und versuche es noch einmal.",
  "nicht-freigegeben": "Zugang anfragen ist gerade noch nicht " +
    "freigeschaltet. Deine Anfrage wurde nicht gesendet. " +
    "Bitte versuche es später noch einmal.",
  unbekannt: "Das hat nicht geklappt. Deine Anfrage wurde nicht " +
    "gesendet. Bitte versuche es noch einmal.",
};

// --- Firestore-Teil (fs = firebase-firestore Modul) ---

// Eigene Anfrage lesen (nur das eigene Dokument, Regeln erzwingen das).
export async function myRequest(fs, db, uid) {
  const snap = await fs.getDoc(fs.doc(db, "accessRequests", uid));
  return snap.exists() ? snap.data() : null;
}

// Nur die Zahlen lesen (config/access ist öffentlich lesbar,
// enthält keine Namen oder E-Mails).
export async function accessConfig(fs, db) {
  const snap = await fs.getDoc(fs.doc(db, "config", "access"));
  return normalizeAccessConfig(snap.exists() ? snap.data() : null);
}

// Live-Stand: Die Seite zeigt neue Zahlen sofort, ohne Neuladen.
// Rückgabe ist die Abmelde-Funktion des Listeners.
export function watchAccessConfig(fs, db, onData, onError) {
  return fs.onSnapshot(fs.doc(db, "config", "access"),
    (snap) => onData(normalizeAccessConfig(
      snap.exists() ? snap.data() : null)),
    (error) => onError(error));
}

// Anfrage senden – in EINER Transaktion: erst eigene Anfrage und
// Platz-Zähler prüfen, dann schreiben. So kann kein zweiter Tipp,
// kein zweites Gerät und kein Wettlauf um den letzten Platz eine
// offene/genehmigte Anfrage überschreiben oder das Limit sprengen:
// Die Transaktion auf dem Zähler-Dokument wird vom Server der
// Reihe nach abgearbeitet, die Regeln prüfen zusätzlich mit.
// Rückgabe: { state, existing, config }
// state "voll" heißt: Limit erreicht, NICHTS wurde gesendet.
export async function submitRequest(fs, db, user, data) {
  const fresh = buildRequest(user, data);
  const ref = fs.doc(db, "accessRequests", user.uid);
  const configRef = fs.doc(db, "config", "access");
  return fs.runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const configSnap = await tx.get(configRef);
    const old = snap.exists() ? snap.data() : null;
    const cfg = normalizeAccessConfig(
      configSnap.exists() ? configSnap.data() : null);
    if (old && !canSubmit(old)) {
      return { state: requestState(old), existing: true, config: cfg };
    }
    if (!old && cfg.full) {
      // Erster Antrag dieser Person, aber kein Platz mehr frei.
      return { state: "voll", existing: false, config: cfg };
    }
    tx.set(ref, fresh);
    if (!old) {
      // Neuer Platz: Zähler in derselben Transaktion erhöhen.
      // Fehlt das Dokument, entsteht es mit Standard-Limit 50.
      tx.set(configRef, {
        limit: cfg.limit,
        taken: cfg.taken + 1,
        approved: cfg.approved,
        updatedAtMs: fresh.createdAtMs,
      });
      return { state: "offen", existing: false,
        config: normalizeAccessConfig(
          { limit: cfg.limit, taken: cfg.taken + 1 }) };
    }
    if (!cfg.exists) {
      // Erneute Anfrage, aber Zähler fehlt noch (Altbestand):
      // Diese Person ist die erste gezählte, Standard-Limit 50.
      tx.set(configRef, {
        limit: DEFAULT_LIMIT, taken: 1, approved: 0,
        updatedAtMs: fresh.createdAtMs,
      });
      return { state: "offen", existing: false,
        config: normalizeAccessConfig(
          { limit: DEFAULT_LIMIT, taken: 1 }) };
    }
    // Erneute Anfrage: schon mitgezählt, Zähler bleibt gleich.
    return { state: "offen", existing: false, config: cfg };
  });
}
