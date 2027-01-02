/*
★ localTrackStore.js

recent tracks cache (indexeddb) instead of firebaseStorage.js

caches up to 3 uploaded audio files directly in the browser so they survive refreshes
and tab closes (indexeddb is used instead of localstorage so raw audio blobs can be saved).

how it works:
- openDatabase: opens the 'fluid-audio-visualizer' db and caches the connection
- saveRecentTrack: saves a new audio file, bumps/overwrites same-name files to the top,
  and deletes the oldest entry if there are more than 3
- getRecentTracks: fetches all saved tracks and returns the 3 most recent ones
*/


const DB_NAME = 'fluid-audio-visualizer';
const STORE_NAME = 'recent-tracks';
const MAX_TRACKS = 3;
let dbPromise;

function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'name' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Local audio storage is blocked.'));
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function getRecentTracks() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).getAll();
    transaction.oncomplete = () => {
      resolve(request.result.sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_TRACKS));
    };
    transaction.onabort = () => reject(transaction.error || request.error);
  });
}

export async function saveRecentTrack(file) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAll();
    request.onsuccess = () => {
      const tracks = request.result.filter((track) => track.name !== file.name);
      const newest = Math.max(Date.now(), ...tracks.map((track) => track.createdAt + 1));
      store.put({ name: file.name, blob: file, createdAt: newest });
      tracks.sort((a, b) => b.createdAt - a.createdAt);
      for (const track of tracks.slice(MAX_TRACKS - 1)) store.delete(track.name);
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || request.error);
  });
}