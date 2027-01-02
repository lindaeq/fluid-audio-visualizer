/*
★ firebaseStorage.js

* unused
old cloud storage alternative to ./localTrackStore.js 
because Blaze plan is paid :( for audio storage but indexed db is free ദ്ദി(˵ •̀ ᴗ - ˵ ) ✧
but will not sync across devices.

- built to sign visitors in via firebase anonymous auth
- upload files up to 10 MB to firebase storage
- save metadata (data bout data) in firestore under users/{uid}/recent_tracks
- only recent 3 recordings

*/

import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInAnonymously } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  getStorage,
  ref,
  uploadBytes,
} from 'firebase/storage';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_RECENT_TRACKS = 3;

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const isConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.storageBucket &&
    firebaseConfig.appId
);

let auth = null;
let db = null;
let storage = null;
let authPromise = null;

// skip setup cleanly when env vars are missing
if (isConfigured) {
  try {
    const app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    storage = getStorage(app);
  } catch (err) {
    console.warn('firebase init failed, running offline:', err);
  }
}

export const isFirebaseEnabled = Boolean(auth && db && storage);

// ensure each visitor has an isolated anonymous uid
function ensureAuth() {
  if (!isFirebaseEnabled) return Promise.resolve(null);
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  if (authPromise) return authPromise;

  authPromise = new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      unsubscribe();
      if (user) {
        resolve(user);
        return;
      }
      try {
        const cred = await signInAnonymously(auth);
        resolve(cred.user);
      } catch (err) {
        console.warn('anonymous sign-in failed, running offline:', err);
        authPromise = null;
        resolve(null);
      }
    });
  });

  return authPromise;
}

// sign in right away on load
if (isFirebaseEnabled) {
  ensureAuth();
}

function getTracksCollection(uid) {
  return collection(db, 'users', uid, 'recent_tracks');
}

// upload audio track, save metadata, and keep only the latest 3
export async function saveUserTrack(file) {
  if (!isFirebaseEnabled) return null;

  if (!file || !file.type.startsWith('audio/')) {
    throw new Error('only audio files are allowed');
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('file exceeds 10 mb limit');
  }

  const user = await ensureAuth();
  if (!user) return null;

  const storagePath = `users/${user.uid}/tracks/${Date.now()}_${file.name}`;
  const storageRef = ref(storage, storagePath);

  await uploadBytes(storageRef, file, { contentType: file.type });
  const url = await getDownloadURL(storageRef);

  const trackMeta = {
    name: file.name,
    url,
    storagePath,
    createdAt: serverTimestamp(),
  };

  const docRef = await addDoc(getTracksCollection(user.uid), trackMeta);

  // trim anything past the newest 3 tracks
  const tracksQuery = query(getTracksCollection(user.uid), orderBy('createdAt', 'desc'));
  const snapshot = await getDocs(tracksQuery);
  const expired = snapshot.docs.slice(MAX_RECENT_TRACKS);

  await Promise.allSettled(
    expired.map(async (trackDoc) => {
      const data = trackDoc.data();
      const tasks = [deleteDoc(trackDoc.ref)];
      if (data.storagePath) {
        tasks.push(
          deleteObject(ref(storage, data.storagePath)).catch((err) => {
            if (err.code !== 'storage/object-not-found') throw err;
          })
        );
      }
      await Promise.all(tasks);
    })
  );

  return {
    id: docRef.id,
    name: file.name,
    url,
    storagePath,
  };
}

// fetch the visitor's top 3 saved tracks
export async function getUserTracks() {
  if (!isFirebaseEnabled) return [];

  try {
    const user = await ensureAuth();
    if (!user) return [];

    const tracksQuery = query(
      getTracksCollection(user.uid),
      orderBy('createdAt', 'desc'),
      limit(MAX_RECENT_TRACKS)
    );
    const snapshot = await getDocs(tracksQuery);

    return snapshot.docs.map((trackDoc) => {
      const data = trackDoc.data();
      return {
        id: trackDoc.id,
        name: data.name,
        url: data.url,
        storagePath: data.storagePath,
        createdAt: data.createdAt,
      };
    });
  } catch (err) {
    console.warn('failed to load recent tracks:', err);
    return [];
  }
}

