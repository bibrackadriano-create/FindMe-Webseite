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
// - Der Zugangscode selbst wird NIE in der Anfrage gespeichert
//   und nie auf der Webseite gezeigt. Nach Genehmigung kommt er
//   persönlich per WhatsApp oder E-Mail (keine automatische
//   Mail – dafür bräuchte es einen Server mit Zahlungsmethode).
// - Die Firestore-Regeln erzwingen dieselben Grenzen noch einmal
//   auf dem Server (siehe Firestore-Regeln-Zugang-Anfrage.txt).

export const REQUEST_DAYS = 14;
export const NAME_MAX = 60;
export const MESSAGE_MAX = 240;

// E-Mail-Vergleiche immer ohne Groß-/Kleinschreibung und Leerzeichen.
export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

// Freitext säubern und hart kürzen (Regeln prüfen dieselben Längen).
export function cleanText(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

// Anfrage-Dokument bauen. Wirft, wenn kein Konto mit bestätigter
// E-Mail angemeldet ist – die Seite zeigt das ehrlich an.
export function buildRequest(user, { name = "", message = "" } = {},
                             now = Date.now()) {
  if (!user || !user.uid || !normalizeEmail(user.email)) {
    throw new Error("Google-Anmeldung nötig");
  }
  if (user.emailVerified !== true) {
    throw new Error("E-Mail nicht bestätigt");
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

// Anfrage senden – in EINER Transaktion: erst den alten Stand
// prüfen, dann schreiben. So kann kein zweiter Tipp / zweites
// Gerät eine offene oder genehmigte Anfrage überschreiben.
// Rückgabe: { state, existing }
export async function submitRequest(fs, db, user, data) {
  const fresh = buildRequest(user, data);
  const ref = fs.doc(db, "accessRequests", user.uid);
  return fs.runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const old = snap.exists() ? snap.data() : null;
    if (old && !canSubmit(old)) {
      return { state: requestState(old), existing: true };
    }
    tx.set(ref, fresh);
    return { state: "offen", existing: false };
  });
}
