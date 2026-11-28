/**
 * Robust, high-capacity IndexedDB Session Storage for Church Care Desktop.
 * Overcomes the 5MB browser/WebView localStorage quota limit, ensuring that
 * all high-resolution embedded ID card & birth certificate Base64 images
 * are preserved across application reloads without truncation or data loss.
 */

const DB_NAME = "ChurchCareCaseStudyDB";
const DB_VERSION = 2;
export const STORE_NAME = "active_case_session";
export const LIBRARY_STORE = "case_library";
export const DRAFTS_STORE = "auto_recovery_drafts";
const KEY = "latest_active_case";

export function getChurchCareDB(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !window.indexedDB) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (e: any) => {
        const db: IDBDatabase = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(LIBRARY_STORE)) {
          const libStore = db.createObjectStore(LIBRARY_STORE, { keyPath: "id" });
          libStore.createIndex("lastModified", "lastModified", { unique: false });
          libStore.createIndex("isPinned", "isPinned", { unique: false });
        }
        if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
          db.createObjectStore(DRAFTS_STORE, { keyPath: "id" });
        }
      };

      request.onsuccess = (e: any) => resolve(e.target.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveSessionToIndexedDB(data: any): Promise<void> {
  const db = await getChurchCareDB();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(data, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadSessionFromIndexedDB(): Promise<any | null> {
  const db = await getChurchCareDB();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(KEY);
      getReq.onsuccess = () => resolve(getReq.result || null);
      getReq.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function clearSessionFromIndexedDB(): Promise<void> {
  const db = await getChurchCareDB();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
