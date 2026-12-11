// Firebase-projektets offentlige config (ikke hemmelig: adgangen styres af firestore.rules).
// Står den som null, er sync slået fra, og 9Notes virker kun lokalt.
export const firebaseConfig = {
  apiKey: 'AIzaSyCqMqqfENPlt3CskUHcrehe6pgbfuer9Jg',
  authDomain: 'notes-e5d57.firebaseapp.com',
  projectId: 'notes-e5d57',
  storageBucket: 'notes-e5d57.firebasestorage.app',
  messagingSenderId: '416185083518',
  appId: '1:416185083518:web:f15499401ac4ca2a825a2f',
};

// Offentlig Web Push-nøgle (VAPID) til påmindelser. Ikke hemmelig.
// Laves i Firebase-konsollen → Project settings → Cloud Messaging → Web Push certificates.
// Står den som null, sendes der ingen push, men påmindelser virker ellers.
export const vapidKey = 'BPfe4kLNxFfOIDcPs4oXXTdyG8OYrdD6Nr9Nid8wnu-NQiqIOiehv0FdK3ewDd7NS6Y4LAjRo22DOob3HwNeVDs';
