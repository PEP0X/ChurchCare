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

/**
 * Saves or updates a case study in the Recent Cases Library
 */
export async function saveCaseToLibrary(
  data: CaseStudyData,
  filePath?: string | null
): Promise<RecentCaseRecord | null> {
  const db = await getChurchCareDB();
  if (!db) return null;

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

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LIBRARY_STORE, "readwrite");
      const store = tx.objectStore(LIBRARY_STORE);

      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as RecentCaseRecord | undefined;
        const isPinned = existing?.isPinned || false;

        const record: RecentCaseRecord = {
          id,
          filePath: filePath || existing?.filePath || null,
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

        store.put(record);

        tx.oncomplete = () => {
          pruneOldCases(db, 100);
          resolve(record);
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
 * Retrieves all stored cases from the library, ordered by Pinned first, then lastModified DESC
 */
export async function getRecentCases(): Promise<RecentCaseRecord[]> {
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
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/**
 * Deletes a single case study from the recent library
 */
export async function deleteCaseFromLibrary(id: string): Promise<boolean> {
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
 * Fast real-time multi-field search across cases
 */
export function searchRecentCases(cases: RecentCaseRecord[], query: string): RecentCaseRecord[] {
  const rawQ = query.trim();
  if (!rawQ) return cases;

  const normalizedQ = normalizeArabicText(rawQ);
  const digitQ = toLatinDigits(rawQ);
  const isDigitOnly = /^\d+$/.test(digitQ);
  const hasDigits = (value?: string | null) => Boolean(value) && toLatinDigits(value as string).includes(digitQ);

  return cases.filter((c) => {
    // 1. Direct National ID or Code match (Arabic or Latin digits)
    if (isDigitOnly) {
      if (hasDigits(c.nationalId)) return true;
      if (hasDigits(c.churchStudyId)) return true;
      if (hasDigits(c.cathedralCareId)) return true;
    }

    // 2. Normalized Text search (Head name, spouse, church, area)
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

    // 3. Search inside children / family members names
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
 * Automatically prunes excess cases older than maxLimit to preserve disk and memory performance
 */
async function pruneOldCases(db: IDBDatabase, maxLimit: number = 100): Promise<void> {
  try {
    const tx = db.transaction(LIBRARY_STORE, "readwrite");
    const store = tx.objectStore(LIBRARY_STORE);
    const req = store.getAll();

    req.onsuccess = () => {
      const list: RecentCaseRecord[] = req.result || [];
      if (list.length <= maxLimit) return;

      // Filter unpinned and sort by oldest first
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
 * Clears entire library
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
