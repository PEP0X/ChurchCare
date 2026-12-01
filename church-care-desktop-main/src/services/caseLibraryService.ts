import { CaseStudyData } from "../types/schema";
import { getHeadOfHouseholdName } from "../utils/caseStudyUtils";
import { getChurchCareDB, LIBRARY_STORE } from "../utils/sessionStorage";

export interface RecentCaseRecord {
  id: string;
  filePath?: string | null;
  headName: string;
  spouseName: string;
  nationalId: string;
  churchStudyId: string;
  cathedralCareId: string;
  churchName: string;
  area: string;
  memberCount: number;
  totalIncome: string;
  totalExpenses: string;
  isPinned: boolean;
  lastModified: number;
  data: CaseStudyData;
}

export interface DuplicateNationalIdMatch {
  caseId: string;
  headName: string;
  churchStudyId: string;
  personName: string;
  role: string;
  nationalId: string;
  lastModified: number;
}

export interface VaultStats {
  totalCases: number;
  pinnedCases: number;
  indexedNationalIds: number;
  dbSizeBytes: number;
  dbPath: string;
  encrypted: boolean;
}

const VAULT_MIGRATED_KEY = "churchcare_sqlite_vault_migrated_v1";
let migrationAttempted = false;

export function isTauriVaultAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

/** Converts Eastern Arabic digits (٠-٩) to 0-9 so "٢٨٥" finds "285" and vice versa. */
export function toLatinDigits(str: string): string {
  return String(str ?? "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/**
 * Normalizes Arabic text for flexible, typo-tolerant search
 */
export function normalizeArabicText(str: string): string {
  if (!str) return "";
  return toLatinDigits(str)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[ًٌٍَُِّْ]/g, "") // Diacritics
    .replace(/\s+/g, " ");
}

/**
 * Extracts a unique, stable ID for a case study
 */
export function generateCaseRecordId(data: CaseStudyData, filePath?: string | null): string {
  if (filePath && filePath.trim()) {
    return filePath.trim();
  }
  const head = getHeadOfHouseholdName(data) || "case";
  const nid = data?.page2?.husband?.national_id || data?.page2?.wife?.national_id || "";
  const code = data?.page1?.church_study_id || data?.page1?.cathedral_care_id || "";
  const cleanHead = head.replace(/[\s\/\\]+/g, "_");
  return `${cleanHead}_${nid || code || "case"}`.toLowerCase();
}

function buildCaseRecord(data: CaseStudyData, filePath?: string | null, isPinned = false): RecentCaseRecord {
  const headName = getHeadOfHouseholdName(data) || "بدون اسم";
  const husband = data?.page2?.husband;
  const wife = data?.page2?.wife;
  const spouseName = (husband?.name === headName ? wife?.name : husband?.name) || "";
  const nationalId = husband?.national_id || wife?.national_id || "";
  const churchStudyId = data?.page1?.church_study_id || "";
  const cathedralCareId = data?.page1?.cathedral_care_id || data?.page6?.cathedral_care_id || "";
  const churchName = data?.page1?.church_name || "";
  const area = data?.page1?.area || "";

  let memberCount = 0;
  if (husband?.name) memberCount++;
  if (wife?.name) memberCount++;
  if (Array.isArray(data?.page3?.family_members)) {
    memberCount += data.page3.family_members.filter((m) => m?.name).length;
  }
  if (Array.isArray(data?.page3?.other_persons)) {
    memberCount += data.page3.other_persons.filter((op) => op?.name).length;
  }

  const totalIncome = String(data?.page4?.income?.total_income ?? "");
  const totalExpenses = String(data?.page4?.expenses?.total_expenses ?? "");
  const id = generateCaseRecordId(data, filePath);

  return {
    id,
    filePath: filePath || null,
    headName,
    spouseName,
    nationalId,
    churchStudyId,
    cathedralCareId,
    churchName,
    area,
    memberCount: Math.max(memberCount, 1),
    totalIncome,
    totalExpenses,
    isPinned,
    lastModified: Date.now(),
    data
  };
}

/**
 * One-time silent migration from legacy browser IndexedDB into the encrypted Rust SQLite Vault
 */
async function migrateLegacyIndexedDbToVault(): Promise<void> {
  if (migrationAttempted || !isTauriVaultAvailable()) return;
  migrationAttempted = true;
  try {
    if (localStorage.getItem(VAULT_MIGRATED_KEY) === "1") return;
    const db = await getChurchCareDB();
    if (!db) return;

    const legacyList: RecentCaseRecord[] = await new Promise((resolve) => {
      try {
        const tx = db.transaction(LIBRARY_STORE, "readonly");
        const store = tx.objectStore(LIBRARY_STORE);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });

    if (legacyList.length > 0) {
      const { invoke } = await import("@tauri-apps/api/core");
      for (const rec of legacyList) {
        try {
          await invoke("db_upsert_case", { record: rec });
        } catch {
          // Continue migrating remaining records
        }
      }
    }
    localStorage.setItem(VAULT_MIGRATED_KEY, "1");
  } catch {
    // Non-fatal
  }
}

/**
 * Saves or updates a case study in the Encrypted Rust SQLite Vault (with IndexedDB fallback in browser)
 */
export async function saveCaseToLibrary(
  data: CaseStudyData,
  filePath?: string | null
): Promise<RecentCaseRecord | null> {
  const record = buildCaseRecord(data, filePath, false);

  if (isTauriVaultAvailable()) {
    try {
      await migrateLegacyIndexedDbToVault();
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<RecentCaseRecord>("db_upsert_case", { record });
    } catch (err) {
      console.warn("SQLite vault upsert failed, falling back to IndexedDB:", err);
    }
  }

  const db = await getChurchCareDB();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_STORE, "readwrite");
      const store = tx.objectStore(LIBRARY_STORE);

      const getReq = store.get(record.id);
      getReq.onsuccess = () => {
        const existing = getReq.result as RecentCaseRecord | undefined;
        const merged: RecentCaseRecord = {
          ...record,
          filePath: filePath || existing?.filePath || null,
          isPinned: existing?.isPinned || false
        };

        store.put(merged);

        tx.oncomplete = () => {
          pruneOldCases(db, 100);
          resolve(merged);
        };
        tx.onerror = () => resolve(null);
      };
      getReq.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Retrieves stored cases from the Encrypted SQLite Vault (with optional FTS5 Arabic query),
 * ordered by Pinned first, then lastModified DESC.
 */
export async function getRecentCases(query?: string): Promise<RecentCaseRecord[]> {
  if (isTauriVaultAvailable()) {
    try {
      await migrateLegacyIndexedDbToVault();
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<RecentCaseRecord[]>("db_list_cases", {
        query: query?.trim() ? query.trim() : null,
        limit: 500
      });
    } catch (err) {
      console.warn("SQLite vault list failed, falling back to IndexedDB:", err);
    }
  }

  const db = await getChurchCareDB();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_STORE, "readonly");
      const store = tx.objectStore(LIBRARY_STORE);
      const req = store.getAll();

      req.onsuccess = () => {
        const list: RecentCaseRecord[] = req.result || [];
        list.sort((a, b) => {
          if (a.isPinned && !b.isPinned) return -1;
          if (!a.isPinned && b.isPinned) return 1;
          return b.lastModified - a.lastModified;
        });
        resolve(query?.trim() ? searchRecentCases(list, query) : list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/**
 * Deletes a single case study from the library / vault
 */
export async function deleteCaseFromLibrary(id: string): Promise<boolean> {
  if (isTauriVaultAvailable()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<boolean>("db_delete_case", { id });
    } catch (err) {
      console.warn("SQLite vault delete failed, falling back to IndexedDB:", err);
    }
  }

  const db = await getChurchCareDB();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_STORE, "readwrite");
      const store = tx.objectStore(LIBRARY_STORE);
      store.delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Toggles the pinned status of a case study
 */
export async function togglePinCase(id: string): Promise<boolean> {
  if (isTauriVaultAvailable()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<boolean>("db_toggle_pin", { id });
    } catch (err) {
      console.warn("SQLite vault togglePin failed, falling back to IndexedDB:", err);
    }
  }

  const db = await getChurchCareDB();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_STORE, "readwrite");
      const store = tx.objectStore(LIBRARY_STORE);
      const getReq = store.get(id);

      getReq.onsuccess = () => {
        const record = getReq.result as RecentCaseRecord | undefined;
        if (!record) {
          resolve(false);
          return;
        }
        record.isPinned = !record.isPinned;
        store.put(record);
        tx.oncomplete = () => resolve(record.isPinned);
        tx.onerror = () => resolve(false);
      };
      getReq.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Checks if a National ID already exists in any other case inside the Encrypted SQLite Vault
 */
export async function checkDuplicateNationalId(
  nationalId: string,
  excludeCaseId?: string | null
): Promise<DuplicateNationalIdMatch[]> {
  const digits = toLatinDigits(nationalId).replace(/\D/g, "");
  if (digits.length < 14 || !isTauriVaultAvailable()) {
    return [];
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<DuplicateNationalIdMatch[]>("db_check_duplicate_national_id", {
      nationalId: digits,
      excludeCaseId: excludeCaseId || null
    });
  } catch {
    return [];
  }
}

/**
 * Retrieves Encrypted SQLite Vault statistics
 */
export async function getVaultStats(): Promise<VaultStats | null> {
  if (!isTauriVaultAvailable()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<VaultStats>("db_get_vault_stats");
  } catch {
    return null;
  }
}

/**
 * Exports all cases into an AES-256-GCM encrypted `.carevault` backup file
 */
export async function exportEncryptedVaultBackup(destPath: string): Promise<number> {
  if (!isTauriVaultAvailable()) {
    throw new Error("تصدير النسخة المشفرة متاح فقط في تطبيق سطح المكتب.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<number>("db_export_encrypted_backup", { destPath });
}

/**
 * Restores and merges cases from an AES-256-GCM encrypted `.carevault` backup file
 */
export async function importEncryptedVaultBackup(srcPath: string): Promise<number> {
  if (!isTauriVaultAvailable()) {
    throw new Error("استعادة النسخة المشفرة متاحة فقط في تطبيق سطح المكتب.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<number>("db_import_encrypted_backup", { srcPath });
}

/**
 * Fast real-time multi-field search across cases (in-memory fallback & tests)
 */
export function searchRecentCases(cases: RecentCaseRecord[], query: string): RecentCaseRecord[] {
  const rawQ = query.trim();
  if (!rawQ) return cases;

  const normalizedQ = normalizeArabicText(rawQ);
  const digitQ = toLatinDigits(rawQ);
  const isDigitOnly = /^\d+$/.test(digitQ);
  const hasDigits = (value?: string | null) => Boolean(value) && toLatinDigits(value as string).includes(digitQ);

  return cases.filter((c) => {
    if (isDigitOnly) {
      if (hasDigits(c.nationalId)) return true;
      if (hasDigits(c.churchStudyId)) return true;
      if (hasDigits(c.cathedralCareId)) return true;
    }

    const normalizedHead = normalizeArabicText(c.headName);
    if (normalizedHead.includes(normalizedQ)) return true;

    if (c.spouseName) {
      const normalizedSpouse = normalizeArabicText(c.spouseName);
      if (normalizedSpouse.includes(normalizedQ)) return true;
    }

    if (c.churchName) {
      const normalizedChurch = normalizeArabicText(c.churchName);
      if (normalizedChurch.includes(normalizedQ)) return true;
    }

    if (c.area) {
      const normalizedArea = normalizeArabicText(c.area);
      if (normalizedArea.includes(normalizedQ)) return true;
    }

    if (c.filePath) {
      if (c.filePath.toLowerCase().includes(rawQ.toLowerCase())) return true;
    }

    if (Array.isArray(c.data?.page3?.family_members)) {
      for (const m of c.data.page3.family_members) {
        if (m?.name && normalizeArabicText(m.name).includes(normalizedQ)) {
          return true;
        }
        if (isDigitOnly && hasDigits(m?.national_id)) {
          return true;
        }
      }
    }

    return false;
  });
}

/**
 * Automatically prunes excess cases older than maxLimit (IndexedDB fallback only)
 */
async function pruneOldCases(db: IDBDatabase, maxLimit: number = 100): Promise<void> {
  try {
    const tx = db.transaction(LIBRARY_STORE, "readwrite");
    const store = tx.objectStore(LIBRARY_STORE);
    const req = store.getAll();

    req.onsuccess = () => {
      const list: RecentCaseRecord[] = req.result || [];
      if (list.length <= maxLimit) return;

      const unpinned = list.filter((c) => !c.isPinned).sort((a, b) => a.lastModified - b.lastModified);
      const toRemove = list.length - maxLimit;
      for (let i = 0; i < toRemove && i < unpinned.length; i++) {
        store.delete(unpinned[i].id);
      }
    };
  } catch {
    // Fail-safe silent ignore
  }
}

/**
 * Clears entire library (IndexedDB fallback)
 */
export async function clearCaseLibrary(): Promise<void> {
  const db = await getChurchCareDB();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_STORE, "readwrite");
      const store = tx.objectStore(LIBRARY_STORE);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
