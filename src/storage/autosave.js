// Zero-dependency IndexedDB autosave & session recovery layer.
// Gracefully degrades to no-op in Node.js, private browsing, or restricted storage environments.

const DB_NAME = 'freeform-3d-cad';
const DB_VERSION = 1;
const STORE_NAME = 'sessions';
const SESSION_KEY = 'latest';

/**
 * Requests persistent browser storage so iPadOS/Safari is less likely to evict IndexedDB autosaves.
 * Fails silently when unsupported.
 */
export async function requestPersistentStorage() {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {}
  return null;
}

function openIndexedDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Creates an autosave store backed by browser IndexedDB, or an injected adapter
 * (`{ get(key), set(key, value), delete(key) }`) for Node.js unit testing.
 */
export function createAutosaveStore(adapter = null) {
  if (adapter) {
    return {
      async save(payload) {
        const record = { ...payload, updatedAt: Date.now() };
        await adapter.set(SESSION_KEY, record);
        return record.updatedAt;
      },
      async load() {
        const rec = await adapter.get(SESSION_KEY);
        return rec || null;
      },
      async clear() {
        await adapter.delete(SESSION_KEY);
        return true;
      },
    };
  }

  let dbPromise = null;
  const getDB = () => {
    if (!dbPromise) {
      dbPromise = openIndexedDB()
        .then((db) => {
          if (!db) {
            dbPromise = null;
            return null;
          }
          db.onclose = () => { dbPromise = null; };
          db.onversionchange = () => {
            try { db.close(); } catch {}
            dbPromise = null;
          };
          return db;
        })
        .catch(() => {
          dbPromise = null;
          return null;
        });
    }
    return dbPromise;
  };

  return {
    async save(payload) {
      try {
        const db = await getDB();
        if (!db) return null;
        const record = { ...payload, updatedAt: Date.now() };
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(record, SESSION_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
        return record.updatedAt;
      } catch {
        return null;
      }
    },

    async load() {
      try {
        const db = await getDB();
        if (!db) return null;
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).get(SESSION_KEY);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
          tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
      } catch {
        return null;
      }
    },

    async clear() {
      try {
        const db = await getDB();
        if (!db) return false;
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(SESSION_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Debounced autosave manager with serialized queue, generation guard (prevents stale saves
 * from resurrecting cleared sessions), version tracking, and automatic flush on tab hide / pagehide.
 */
export class AutosaveManager {
  constructor(options = {}) {
    this.store = options.store || createAutosaveStore();
    this.delayMs = options.delayMs ?? 800;
    this.onSaved = options.onSaved || null;
    this.getPayload = null;
    this.getVersion = null;
    this.timer = null;
    this.disposed = false;
    this._generation = 0;
    this._opChain = Promise.resolve();

    this.handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        this.flush();
      }
    };
    this.handlePageHide = () => {
      this.flush();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.handlePageHide);
    }
  }

  schedule(getPayloadFn, getVersionFn = null) {
    if (this.disposed) return;
    this.getPayload = getPayloadFn;
    this.getVersion = getVersionFn;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flush();
    }, this.delayMs);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.getPayload || this.disposed) return Promise.resolve(null);
    const getter = this.getPayload;
    const versionGetter = this.getVersion;
    this.getPayload = null;
    this.getVersion = null;

    let payload = null;
    let savedVersion = undefined;
    try {
      savedVersion = versionGetter ? versionGetter() : undefined;
      payload = getter();
    } catch {
      return Promise.resolve(null);
    }
    if (!payload) return Promise.resolve(null);

    const gen = ++this._generation;
    const run = this._opChain.then(async () => {
      if (this.disposed || gen !== this._generation) return null;
      try {
        const ts = await this.store.save(payload);
        if (ts && !this.disposed && gen === this._generation && this.onSaved) {
          this.onSaved(ts, savedVersion);
        }
        return ts;
      } catch {
        return null;
      }
    });
    this._opChain = run.catch(() => {});
    return run;
  }

  async load() {
    await this._opChain.catch(() => {});
    return this.store.load();
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = null;
    this.getPayload = null;
    this.getVersion = null;
    const gen = ++this._generation;
    const run = this._opChain.then(async () => {
      if (gen !== this._generation) return false;
      return this.store.clear();
    });
    this._opChain = run.catch(() => {});
    return run;
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = null;
    this.getPayload = null;
    this.getVersion = null;
    this._generation++;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handlePageHide);
    }
  }
}
