import { CaseStudyData } from "../types/schema";
import { getHeadOfHouseholdName } from "../utils/caseStudyUtils";
import { getChurchCareDB, DRAFTS_STORE } from "../utils/sessionStorage";

export interface AutoRecoveryDraft {
  id: "active_emergency_draft";
  timestamp: number;
  headName: string;
  nationalId: string;
  churchStudyId: string;
  filePath?: string | null;
  data: CaseStudyData;
}

const DRAFT_KEY = "active_emergency_draft";

/**
 * Saves a silent background auto-recovery draft
 */
export async function saveEmergencyDraft(
  data: CaseStudyData,
  filePath?: string | null
): Promise<void> {
  const db = await getChurchCareDB();
  if (!db) return;

  const headName = getHeadOfHouseholdName(data) || "حالة بدون اسم";
  const nationalId =
    data?.page2?.husband?.national_id || data?.page2?.wife?.national_id || "";
  const churchStudyId = data?.page1?.church_study_id || "";

  // Do not save blank drafts
  if (!headName && !nationalId && !churchStudyId && (!data?.page1?.church_name || data.page1.church_name === "كنيسة الشهيد أبي سيفين بالقلج")) {
    const p1Empty = !data?.page1?.responsible_priest && !data?.page1?.area;
    const p2Empty = !data?.page2?.husband?.name && !data?.page2?.wife?.name;
    if (p1Empty && p2Empty) return;
  }

  const draft: AutoRecoveryDraft = {
    id: DRAFT_KEY,
    timestamp: Date.now(),
    headName,
    nationalId,
    churchStudyId,
    filePath: filePath || null,
    data
  };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DRAFTS_STORE, "readwrite");
      const store = tx.objectStore(DRAFTS_STORE);
      store.put(draft);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Retrieves the stored emergency auto-recovery draft if available
 */
export async function getEmergencyDraft(): Promise<AutoRecoveryDraft | null> {
  const db = await getChurchCareDB();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DRAFTS_STORE, "readonly");
      const store = tx.objectStore(DRAFTS_STORE);
      const req = store.get(DRAFT_KEY);

      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Clears the emergency draft (called when user explicitly saves or closes case)
 */
export async function clearEmergencyDraft(): Promise<void> {
  const db = await getChurchCareDB();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DRAFTS_STORE, "readwrite");
      const store = tx.objectStore(DRAFTS_STORE);
      store.delete(DRAFT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Checks if a draft has meaningful content to offer for recovery
 */
export function isDraftWorthRecovering(draft: AutoRecoveryDraft | null): boolean {
  if (!draft || !draft.data) return false;
  const d = draft.data;
  const hasHead = Boolean(d?.page2?.husband?.name || d?.page2?.wife?.name);
  const hasId = Boolean(d?.page2?.husband?.national_id || d?.page2?.wife?.national_id);
  const hasChurchId = Boolean(d?.page1?.church_study_id);
  const hasChurchName = Boolean(d?.page1?.church_name && d.page1.church_name !== "كنيسة الشهيد أبي سيفين بالقلج");
  const hasPriest = Boolean(d?.page1?.responsible_priest);
  const hasFamily = Array.isArray(d?.page3?.family_members) && d.page3.family_members.length > 0;

  return hasHead || hasId || hasChurchId || hasChurchName || hasPriest || hasFamily;
}
