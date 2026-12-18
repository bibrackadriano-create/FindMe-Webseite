// FindMe Web-Konfiguration (Entwurf, noch nicht veröffentlicht).
// Diese Kennungen sind keine Passwörter; der Schutz kommt aus
// Google-Anmeldung + Firestore-Regeln.
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAZSat-dEA7sALRZnLqyqVOlN-1kpAqvUo",
  authDomain: "findme-55b9b.firebaseapp.com",
  projectId: "findme-55b9b",
  storageBucket: "findme-55b9b.firebasestorage.app",
  messagingSenderId: "390166063458",
  appId: "1:390166063458:web:9ae362974d8eceae03243b"
};

export const FIREBASE_READY =
  !Object.values(FIREBASE_CONFIG).some((value) =>
    String(value).startsWith("HIER_"));
