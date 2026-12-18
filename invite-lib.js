// FindMe Einladungs-Codes – gemeinsame Logik
//
// Sicherheit in Kürze:
// - Der Code selbst wird NIE gespeichert. In Firestore liegt nur sein
//   SHA-256-Hash als Dokumentname in "betaInvites/{codeHash}".
//   Wer die Datenbank sieht, kennt den Code trotzdem nicht.
// - Einlösen geht nur angemeldet mit Google und in EINER Transaktion:
//   Einladung wird als benutzt markiert UND das Konto freigeschaltet
//   ("allowedUsers/{uid}"). Entweder beides oder nichts.
// - Danach ist der Code wertlos: zweites Einlösen schlägt fehl,
//   auch mit einem anderen Google-Konto.
// - Die App prüft beim Start "allowedUsers/{uid}". Eine einfach
//   weitergegebene APK nützt Fremden deshalb nichts.

export const ADMIN_EMAIL = "bibrack.adriano@gmail.com";
// Beta-Regeln (beta-regeln.html): Version + Stand der Zustimmung.
// Muss in access-request-lib.js, beta-regeln.html und den
// Firestore-Regeln gleich sein – Tests prüfen das.
export const TERMS_VERSION = "1.0";
export const TERMS_DATE = "18. Dezember 2026";
// Zustimmung aktuell? (Version gleich + Zeitpunkt vorhanden)
export function termsAcceptedCurrent(data) {
  return !!data && data.termsVersion === TERMS_VERSION &&
    Number(data.termsAcceptedAtMs) > 0;
}
// E-Mail-Vergleiche immer ohne Groß-/Kleinschreibung und Leerzeichen.
export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}
export function isAdminEmail(email) {
  return normalizeEmail(email) === normalizeEmail(ADMIN_EMAIL);
}

export const APK_URL =
  "https://raw.githubusercontent.com/bibrackadriano-create/FindMe-Updates/main/FindMe.apk";

// 20 Zeichen aus 32er-Alphabet = 100 Bit Zufall. Raten ist praktisch
// ausgeschlossen, auch ohne Rate-Limit (das es ohne Server nicht gibt).
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // ohne I, L, O, 0, 1
export const CODE_LENGTH = 20;

export function generateCode() {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (const b of bytes) raw += ALPHABET[b % ALPHABET.length];
  return formatCode(raw);
}

// Anzeige: XXXX-XXXX-XXXX-XXXX-XXXX (Bindestriche sind nur Kosmetik)
export function formatCode(raw) {
  return raw.replace(/(.{4})(?=.)/g, "$1-");
}

export function normalizeCode(input) {
  return String(input || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/O/g, "0") // nie gültig, führt sauber zu "ungültig"
    .slice(0, CODE_LENGTH);
}

export function isCodeShape(input) {
  const raw = normalizeCode(input);
  return raw.length === CODE_LENGTH &&
    [...raw].every((c) => ALPHABET.includes(c));
}

export async function hashCode(input) {
  const raw = normalizeCode(input);
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode("findme-invite:" + raw));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Reine Zustands-Entscheidung (auch für Tests ohne Firebase).
// invite: null | {status, expiresAtMs, boundEmail}
// Rückgabe: "ok" | "ungueltig" | "benutzt" | "widerrufen" |
// "abgelaufen" | "falsches-konto"
export function inviteState(invite, userEmail, nowMs) {
  if (!invite) return "ungueltig";
  if (invite.status === "widerrufen") return "widerrufen";
  if (invite.status !== "offen") return "benutzt";
  if (invite.expiresAtMs && invite.expiresAtMs < nowMs) return "abgelaufen";
  // Nur wenn eine Bindung gesetzt ist, gilt sie (Groß-/Kleinschreibung egal).
  if (normalizeEmail(invite.boundEmail) &&
      normalizeEmail(invite.boundEmail) !== normalizeEmail(userEmail)) {
    return "falsches-konto";
  }
  return "ok";
}

// Fehler ehrlich unterscheiden statt alles "ungültig" zu nennen.
export function errorState(error) {
  const code = String((error && error.code) || "");
  if (code.includes("unavailable") || code.includes("network") ||
      code.includes("deadline-exceeded") || code.includes("cancelled") ||
      code.includes("aborted")) return "netzwerk";
  if (code.includes("permission-denied") ||
      code.includes("unauthenticated")) return "keine-berechtigung";
  return "ungueltig";
}

export const STATE_TEXT = {
  ungueltig: "Dieser Code ist ungültig. Prüfe die Schreibweise oder bitte die Person, die dich eingeladen hat, um einen neuen Code.",
  benutzt: "Dieser Code wurde schon benutzt und ist jetzt ungültig. Jeder Code geht nur einmal.",
  widerrufen: "Dieser Code wurde widerrufen und ist jetzt ungültig. Bitte die Person, die dich eingeladen hat, um einen neuen Code.",
  abgelaufen: "Dieser Code ist abgelaufen. Bitte die Person, die dich eingeladen hat, um einen neuen Code.",
  "falsches-konto": "Dieser Code ist für ein anderes Google-Konto gedacht. Melde dich mit dem eingeladenen Konto an.",
  netzwerk: "Keine Verbindung zum Server. Dein Code wurde nicht verbraucht. Prüfe dein Internet und versuche es noch einmal.",
  "keine-berechtigung": "Keine Berechtigung für diese Einladung. Prüfe, ob du mit dem eingeladenen Google-Konto angemeldet bist, oder bitte um einen neuen Code.",
};

// --- Firestore-Teil (fs = firebase-firestore Modul) ---

// Nur Admin (Regeln erzwingen das zusätzlich serverseitig).
export async function createInvite(fs, db, { days = 7, boundEmail = "", note = "" } = {}) {
  const code = generateCode();
  const codeHash = await hashCode(code);
  const now = Date.now();
  await fs.setDoc(fs.doc(db, "betaInvites", codeHash), {
    status: "offen",
    createdAtMs: now,
    expiresAtMs: now + days * 24 * 60 * 60 * 1000,
    boundEmail: normalizeEmail(boundEmail),
    note: note.trim().slice(0, 80),
    usedByUid: "",
    usedAtMs: 0,
  });
  return code; // Klartext existiert nur hier + in der Einladungs-Nachricht
}

// Einlösen: Transaktion, damit der Code garantiert nur einmal geht,
// auch wenn zwei Leute ihn gleichzeitig eingeben.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Frisch erstellter Code kann serverseitig noch unterwegs sein
// (App-Speicherung). Fehlendes Dokument deshalb kurz erneut
// pruefen statt sofort "ungueltig"; echter falscher Code bleibt
// nach den Versuchen ungueltig und wird nie verbraucht.
export const REDEEM_RETRY_DELAYS_MS = [3000, 5000, 8000];

export async function redeemInvite(fs, db, user, codeInput,
                                   retryDelaysMs = REDEEM_RETRY_DELAYS_MS,
                                   termsAccepted = false) {
  // Ohne Häkchen bei den Beta-Regeln wird kein Code verbraucht.
  if (termsAccepted !== true) return { state: "regeln-nicht-akzeptiert" };
  if (!isCodeShape(codeInput)) return { state: "ungueltig" };
  const codeHash = await hashCode(codeInput);
  const inviteRef = fs.doc(db, "betaInvites", codeHash);
  const allowedRef = fs.doc(db, "allowedUsers", user.uid);
  for (let attempt = 0; ; attempt++) {
  try {
    const result = await fs.runTransaction(db, async (tx) => {
      const [inviteSnap, allowedSnap] = await Promise.all([
        tx.get(inviteRef), tx.get(allowedRef),
      ]);
      if (allowedSnap.exists()) return { state: "schon-frei" };
      const invite = inviteSnap.exists() ? inviteSnap.data() : null;
      const state = inviteState(invite, user.email, Date.now());
      if (state !== "ok") return { state };
      tx.update(inviteRef, {
        status: "benutzt",
        usedByUid: user.uid,
        usedAtMs: Date.now(),
      });
      tx.set(allowedRef, {
        email: normalizeEmail(user.email),
        viaInvite: codeHash,
        allowedAtMs: Date.now(),
        termsVersion: TERMS_VERSION,
        termsAcceptedAtMs: Date.now(),
      });
      return { state: "ok" };
    });
    if (result.state !== "ungueltig"
        || attempt >= retryDelaysMs.length) return result;
    await sleep(retryDelaysMs[attempt]);
  } catch (error) {
    // Netzwerk / Berechtigung / ungültig ehrlich unterscheiden.
    return { state: errorState(error), errorCode: error?.code || "" };
  }
  }
}

export async function isAllowed(fs, db, uid) {
  const snap = await fs.getDoc(fs.doc(db, "allowedUsers", uid));
  return snap.exists();
}

// Freigabe-Daten (oder null) – u. a. ob die Beta-Regeln schon
// in aktueller Version akzeptiert wurden.
export async function allowedInfo(fs, db, uid) {
  const snap = await fs.getDoc(fs.doc(db, "allowedUsers", uid));
  return snap.exists() ? snap.data() : null;
}

// Zustimmung nachträglich speichern (Konto war schon frei, z. B.
// Code in der App eingelöst oder von Adriano eingetragen):
// nur die beiden Zustimmungs-Felder, Regeln erzwingen das.
export async function acceptTerms(fs, db, user, now = Date.now()) {
  await fs.updateDoc(fs.doc(db, "allowedUsers", user.uid), {
    termsVersion: TERMS_VERSION,
    termsAcceptedAtMs: now,
  });
  return { termsVersion: TERMS_VERSION, termsAcceptedAtMs: now };
}
