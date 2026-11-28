import type {
  CaseStudyData,
  OtherResident,
  ExtraPage,
  ExtraIdCardsPage,
  ExtraBirthCertsPage,
  DuplicatedLedgerPage
} from "../types/schema";
import { recalculatePage4Totals, MIDDLE_TABLE_PROJECT_BINDINGS } from "./page4Calculations";
import { getHeadOfHouseholdName, getSpouseHeadOfHouseholdName } from "./caseStudyUtils";
import { sortExtraPages, ID_CARD_LABELS, BIRTH_CERT_LABELS } from "./extraPages";

/*
 * Case data model helpers: the empty case, loading/normalizing saved files (including
 * older formats), and small queries over a case. Pure functions with no React or Tauri
 * dependencies, so they can be unit-tested.
 */

// Counts all embedded images in case study
export function countEmbeddedImages(d: CaseStudyData): number {
  let count = 0;
  if (d.husband_id_image && typeof d.husband_id_image === "string" && d.husband_id_image.trim()) count++;
  if (d.husband_id_back_image && typeof d.husband_id_back_image === "string" && d.husband_id_back_image.trim()) count++;
  if (d.wife_id_image && typeof d.wife_id_image === "string" && d.wife_id_image.trim()) count++;
  if (d.wife_id_back_image && typeof d.wife_id_back_image === "string" && d.wife_id_back_image.trim()) count++;
  if (Array.isArray(d.extra_pages)) {
    for (const ep of d.extra_pages) {
      if (ep.type === "id_cards" || ep.type === "birth_certs") {
        for (const img of ep.images || []) {
          if (img && typeof img === "string" && img.trim()) {
            count++;
          }
        }
      }
    }
  }
  return count;
}

export const INITIAL_EMPTY_STATE: CaseStudyData = {
  husband_id_image: undefined,
  husband_id_back_image: undefined,
  wife_id_image: undefined,
  wife_id_back_image: undefined,
  page1: {
    study_date: "",
    church_study_id: "",
    church_name: "",
    day: "",
    month: "",
    year: "",
    area: "",
    responsible_priest: "",
    cathedral_care_id: "",
    church_membership_id: ""
  },
  page2: {
    husband: {
      name: "",
      nickname: "",
      national_id: "",
      job: "",
      salary: "",
      phone: "",
      confession_father: "",
      insurance_no: "",
      status: "present",
      custom_status: ""
    },
    wife: {
      name: "",
      nickname: "",
      national_id: "",
      job: "",
      salary: "",
      phone: "",
      confession_father: "",
      insurance_no: ""
    },
    address: {
      street: "",
      building_no: "",
      governorate: "",
      area: "",
      landmark: "",
      housing_type: "",
      children_phones: "",
      notes: ""
    },
    gov_programs: {
      has_ration_card: "نعم",
      ration_members_count: "",
      program_1: "بلا",
      program_2: "بلا"
    }
  },
  page3: {
    family_members: [],
    other_persons: [],
    housing_description: "",
    medical_conditions: {
      diseases: "",
      mental_addiction: "",
      disability: "",
      abandoned_parent: "",
      other_circumstances: ""
    }
  },
  page4: {
    church_aid: [],
    income: {
      church_aid: "",
      medical_aid: "",
      study_aid: "",
      base_salary: "",
      side_project: "",
      relatives_aid: "",
      total_income: ""
    },
    expenses: {
      living_basics: "",
      utilities: "",
      phone: "",
      rent: "",
      medical: "",
      education: "",
      total_expenses: ""
    }
  },
  page5: {
    duration: "",
    entry_reason: "",
    approved_amount: "",
    notes: "",
    committee_members: ["", "", ""]
  },
  page6: {
    family_head: "",
    church_records_id: "",
    cathedral_care_id: "",
    church_membership_id: "",
    from_date: "",
    to_date: "",
    aid_ledger: [],
    signatures: ["", "", ""]
  }
};

/**
 * Detects legacy mock test data (e.g. from development sample state)
 * so that the user's workspace starts 100% clean and pristine.
 */
export function isMockTestData(raw: any): boolean {
  if (!raw || typeof raw !== "object") return false;
  const p1 = raw.page1 || raw.Page1 || {};
  const p2 = raw.page2 || raw.Page2 || {};
  const husband = p2.husband || {};
  const wife = p2.wife || {};

  if (husband.name === "مينا حنا الله جرجس") return true;
  if (husband.national_id === "28504121470997") return true;
  if (wife.name === "مريم فهيم زكي عبد المسيح") return true;
  if (
    p1.church_study_id === "784/2026" &&
    (p1.cathedral_care_id === "CAT-9042" || p1.responsible_priest === "القمص بيشوي حليم")
  ) {
    return true;
  }
  return false;
}

/**
 * Returns a pristine, clean initial state with no dummy/mock data.
 * Prefills today's date and the church name if locked by hardware license.
 */
export function getCleanInitialState(lockedChurch?: string | null): CaseStudyData {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const year = String(now.getFullYear());
  const formattedDate = `${year}/${month}/${day}`;

  return {
    ...INITIAL_EMPTY_STATE,
    page1: {
      ...INITIAL_EMPTY_STATE.page1,
      study_date: formattedDate,
      day,
      month,
      year,
      church_name: lockedChurch || ""
    },
    page2: {
      ...INITIAL_EMPTY_STATE.page2,
      husband: { ...INITIAL_EMPTY_STATE.page2.husband },
      wife: { ...INITIAL_EMPTY_STATE.page2.wife },
      address: { ...INITIAL_EMPTY_STATE.page2.address },
      gov_programs: { ...INITIAL_EMPTY_STATE.page2.gov_programs }
    },
    page3: {
      ...INITIAL_EMPTY_STATE.page3,
      family_members: [],
      other_persons: [],
      medical_conditions: { ...INITIAL_EMPTY_STATE.page3.medical_conditions }
    },
    page4: {
      ...INITIAL_EMPTY_STATE.page4,
      church_aid: [],
      income: { ...INITIAL_EMPTY_STATE.page4.income },
      expenses: { ...INITIAL_EMPTY_STATE.page4.expenses }
    },
    page5: {
      ...INITIAL_EMPTY_STATE.page5,
      committee_members: ["", "", ""]
    },
    page6: {
      ...INITIAL_EMPTY_STATE.page6,
      aid_ledger: [],
      signatures: ["", "", ""]
    },
    extra_pages: []
  };
}

/**
 * Deeply validates, normalizes, and merges incoming JSON data with INITIAL_EMPTY_STATE
 * to ensure 100% data integrity without missing keys or crash vectors.
 */
/** Splits "2026/11/28", "2026-11-28" or "28/11/2026" into its parts (empty strings when unknown). */
export function splitDateParts(value: unknown): { day: string; month: string; year: string } {
  const parts = String(value ?? "").trim().replace(/-/g, "/").split("/");
  if (parts.length !== 3) return { day: "", month: "", year: "" };
  const [p0, p1, p2] = parts;
  return p0.length === 4 ? { year: p0, month: p1, day: p2 } : { day: p0, month: p1, year: p2 };
}

export function sanitizeAndMergeCaseData(raw: any): CaseStudyData {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    // A fresh copy: never hand out the shared INITIAL_EMPTY_STATE objects themselves
    return structuredClone(INITIAL_EMPTY_STATE);
  }

  // Handle both page1 and legacy Page1
  const rawP1 = raw.page1 || raw.Page1 || {};
  const page1: CaseStudyData["page1"] = {
    study_date: String(rawP1.study_date || rawP1.studyDate || INITIAL_EMPTY_STATE.page1.study_date || ""),
    church_study_id: String(rawP1.church_study_id || rawP1.churchStudyId || rawP1.study_id || ""),
    church_name: String(rawP1.church_name || rawP1.churchName || INITIAL_EMPTY_STATE.page1.church_name || ""),
    // Older files may only have the combined date: fill the separate boxes from it
    day: String(rawP1.day ?? splitDateParts(rawP1.study_date || rawP1.studyDate).day ?? ""),
    month: String(rawP1.month ?? splitDateParts(rawP1.study_date || rawP1.studyDate).month ?? ""),
    year: String(rawP1.year ?? splitDateParts(rawP1.study_date || rawP1.studyDate).year ?? ""),
    area: String(rawP1.area || ""),
    responsible_priest: String(rawP1.responsible_priest || rawP1.responsiblePriest || ""),
    cathedral_care_id: String(rawP1.cathedral_care_id || rawP1.cathedralCareId || ""),
    church_membership_id: String(rawP1.church_membership_id || rawP1.churchMembershipId || "")
  };

  const rawP2 = raw.page2 || raw.Page2 || {};
  const rawHusband = rawP2.husband || {};
  const rawWife = rawP2.wife || {};
  const rawAddress = rawP2.address || {};
  const rawGov = rawP2.gov_programs || {};

  const page2: CaseStudyData["page2"] = {
    ...rawP2,
    husband: {
      ...rawHusband,
      name: String(rawHusband.name || ""),
      nickname: String(rawHusband.nickname || ""),
      national_id: String(rawHusband.national_id || rawHusband.nationalId || ""),
      job: String(rawHusband.job || ""),
      salary: rawHusband.salary ?? "",
      phone: String(rawHusband.phone || ""),
      confession_father: String(rawHusband.confession_father || rawHusband.confessionFather || ""),
      insurance_no: String(rawHusband.insurance_no || rawHusband.insuranceNo || ""),
      status: rawHusband.status || "present",
      custom_status: String(rawHusband.custom_status || "")
    },
    wife: {
      ...rawWife,
      name: String(rawWife.name || ""),
      nickname: String(rawWife.nickname || ""),
      national_id: String(rawWife.national_id || rawWife.nationalId || ""),
      job: String(rawWife.job || ""),
      salary: rawWife.salary ?? "",
      phone: String(rawWife.phone || ""),
      confession_father: String(rawWife.confession_father || rawWife.confessionFather || ""),
      insurance_no: String(rawWife.insurance_no || rawWife.insuranceNo || ""),
      status: rawWife.status || "present",
      custom_status: String(rawWife.custom_status || "")
    },
    address: {
      ...rawAddress,
      street: String(rawAddress.street || ""),
      building_no: String(rawAddress.building_no || rawAddress.buildingNo || ""),
      governorate: String(rawAddress.governorate || ""),
      area: String(rawAddress.area || ""),
      landmark: String(rawAddress.landmark || ""),
      housing_type: String(rawAddress.housing_type || rawAddress.housingType || rawP2.housing_type || ""),
      children_phones: String(rawAddress.children_phones || rawAddress.childrenPhones || ""),
      notes: String(rawAddress.notes || "")
    },
    housing_type: rawP2.housing_type,
    emergency_contacts: Array.isArray(rawP2.emergency_contacts) ? rawP2.emergency_contacts : [],
    gov_programs: {
      ...rawGov,
      has_ration_card: String(rawGov.has_ration_card ?? rawGov.hasRationCard ?? "نعم"),
      ration_members_count: rawGov.ration_members_count ?? rawGov.rationMembersCount ?? "",
      program_1: String(rawGov.program_1 || rawGov.program1 || "بلا"),
      program_2: String(rawGov.program_2 || rawGov.program2 || "بلا")
    }
  };

  const rawP3 = raw.page3 || raw.Page3 || {};
  const rawMed = rawP3.medical_conditions || {};

  // Lossless 3-way synchronization for Page 3 other members:
  // Merges other_persons, family_other_members, and other_members seamlessly
  const rawOtherPersons = Array.isArray(rawP3.other_persons) ? rawP3.other_persons : [];
  const rawFom = rawP3.family_other_members;
  const rawOm = rawP3.other_members;

  const isOneBased = (src: any) => {
    if (!src) return false;
    if (Array.isArray(src)) {
      return src[0] == null && (src[1] != null || src[2] != null);
    }
    if (typeof src === "object") {
      return ("1" in src || 1 in src) && !("0" in src || 0 in src);
    }
    return false;
  };

  const isFom1 = isOneBased(rawFom);
  const isOm1 = isOneBased(rawOm);

  const normalizedOtherPersons: OtherResident[] = [];
  const normalizedFom: any[] = [];
  const normalizedOm: any[] = [];

  for (let idx = 0; idx < 4; idx++) {
    const rowNum = idx + 1; // 1, 2, 3, 4
    const op = rawOtherPersons[idx];
    const fom = isFom1
      ? (Array.isArray(rawFom) ? rawFom[rowNum] : rawFom?.[rowNum] ?? rawFom?.[String(rowNum)])
      : (Array.isArray(rawFom) ? rawFom[idx] : rawFom?.[idx] ?? rawFom?.[String(idx)]);
    const om = isOm1
      ? (Array.isArray(rawOm) ? rawOm[rowNum] : rawOm?.[rowNum] ?? rawOm?.[String(rowNum)])
      : (Array.isArray(rawOm) ? rawOm[idx] : rawOm?.[idx] ?? rawOm?.[String(idx)]);

    const name = String(op?.name || fom?.name || om?.name || "").trim();
    const nid = String(op?.national_id || op?.nationalId || fom?.national_id || fom?.nid || om?.national_id || om?.nid || "").trim();
    const kinship = String(op?.kinship || fom?.relavent || fom?.kinship || om?.relavent || om?.kinship || "").trim();
    const status = String(op?.social_status || op?.socialStatus || fom?.Status || fom?.social_status || om?.Status || om?.social_status || "").trim();
    const eduJob = String(op?.education_job || op?.educationJob || fom?.sYear || fom?.education_job || om?.sYear || om?.education_job || "").trim();
    const income = op?.income ?? fom?.income ?? om?.income ?? "";
    const confession = String(op?.confession_father || op?.confessionFather || fom?.confession_father || om?.confession_father || "").trim();

    const hasData = Boolean(name || nid || kinship || status || eduJob || (income !== "" && income !== null && income !== undefined) || confession);

    // Automated deduplication: if this row has identical name AND nid to the previous row, it's a ghost duplicate
    const prevRow = normalizedOtherPersons.filter(Boolean).slice(-1)[0];
    const isDuplicateOfPrev = prevRow && hasData && (
      (nid && prevRow.national_id && nid === prevRow.national_id) ||
      (name && prevRow.name && name === prevRow.name && (!nid || nid === prevRow.national_id))
    );

    if (hasData && !isDuplicateOfPrev) {
      normalizedOtherPersons[idx] = {
        id: String(op?.id || rowNum),
        name,
        national_id: nid,
        kinship,
        social_status: status,
        ...(eduJob ? { education_job: eduJob } : {}),
        ...(income ? { income } : {}),
        ...(confession ? { confession_father: confession } : {})
      } as any;

      normalizedFom[rowNum] = {
        name,
        national_id: nid,
        relavent: kinship,
        Status: status,
        sYear: eduJob,
        confession_father: confession
      };

      normalizedOm[rowNum] = {
        income
      };
    }
  }
  const cleanOtherPersons = normalizedOtherPersons.filter(Boolean);

  const page3: CaseStudyData["page3"] = {
    ...rawP3,
    family_members: Array.isArray(rawP3.family_members)
      ? rawP3.family_members.map((m: any, idx: number) => ({
        id: String(m.id || idx + 1),
        name: String(m.name || ""),
        national_id: String(m.national_id || m.nationalId || ""),
        social_status: String(m.social_status || m.socialStatus || ""),
        education_job: String(m.education_job || m.educationJob || ""),
        income: m.income ?? "",
        confession_father: String(m.confession_father || m.confessionFather || "")
      }))
      : [],
    other_persons: cleanOtherPersons,
    family_other_members: normalizedFom,
    other_members: normalizedOm,
    housing_description: String(rawP3.housing_description || ""),
    family_members_notes: String(rawP3.family_members_notes || ""),
    other_members_notes: String(rawP3.other_members_notes || ""),
    medical_conditions: {
      ...rawMed,
      diseases: String(rawMed.diseases || ""),
      continuous_treatment: String(rawMed.continuous_treatment || ""),
      mental_addiction: String(rawMed.mental_addiction || ""),
      disability: String(rawMed.disability || ""),
      abandoned_parent: String(rawMed.abandoned_parent || ""),
      other_circumstances: String(rawMed.other_circumstances || "")
    }
  };

  const rawP4 = raw.page4 || raw.Page4 || {};
  const rawIncome = rawP4.income || {};
  const rawExpenses = rawP4.expenses || {};
  const pensionVal = raw["الدخل الشهري - معاش"] ?? rawP4.pension ?? rawIncome.pension ?? "";

  let page4: CaseStudyData["page4"] = {
    ...rawP4,
    church_aid: Array.isArray(rawP4.church_aid)
      ? rawP4.church_aid.map((a: any, idx: number) => ({
        id: String(a.id || idx + 1),
        church_name: String(a.church_name || a.churchName || ""),
        value: Number(a.value) || 0,
        purpose: String(a.purpose || "")
      }))
      : [],
    total_church_aid: rawP4.total_church_aid ?? 0,
    church_aid_total_notes: String(rawP4.church_aid_total_notes || ""),
    pension: pensionVal,
    income: {
      ...rawIncome,
      church_aid: rawIncome.church_aid ?? "",
      medical_aid: rawIncome.medical_aid ?? "",
      study_aid: rawIncome.study_aid ?? "",
      base_salary: rawIncome.base_salary ?? "",
      side_project: rawIncome.side_project ?? "",
      relatives_aid: rawIncome.relatives_aid ?? "",
      pension: pensionVal,
      total_income: rawIncome.total_income ?? ""
    },
    expenses: {
      ...rawExpenses,
      living_basics: rawExpenses.living_basics ?? "",
      utilities: rawExpenses.utilities ?? "",
      phone: rawExpenses.phone ?? "",
      rent: rawExpenses.rent ?? "",
      medical: rawExpenses.medical ?? "",
      education: rawExpenses.education ?? "",
      total_expenses: rawExpenses.total_expenses ?? ""
    }
  };

  // Sanitize any Middle Table project bindings in raw if they contain text like "لا يوجد"
  const sanitizedRaw = { ...raw };
  for (const pKey of MIDDLE_TABLE_PROJECT_BINDINGS) {
    if (sanitizedRaw[pKey] !== undefined && sanitizedRaw[pKey] !== null) {
      const pStr = String(sanitizedRaw[pKey]).trim();
      if (pStr && !/[\d٠-٩]/.test(pStr)) {
        sanitizedRaw[pKey] = "";
      }
    }
  }

  page4 = recalculatePage4Totals(page4, { ...sanitizedRaw, page2, page3, ["الدخل الشهري - معاش"]: pensionVal });

  const rawP5 = raw.page5 || raw.Page5 || {};
  const rawComm = Array.isArray(rawP5.committee_members) ? rawP5.committee_members : [];
  const page5: CaseStudyData["page5"] = {
    ...rawP5,
    duration: String(rawP5.duration || ""),
    entry_reason: String(rawP5.entry_reason || ""),
    approved_amount: rawP5.approved_amount ?? "",
    notes: String(rawP5.notes || ""),
    other_notes: String(rawP5.other_notes || ""),
    committee_members: [
      String(rawComm[0] || ""),
      String(rawComm[1] || ""),
      String(rawComm[2] || "")
    ]
  };

  const rawP6 = raw.page6 || raw.Page6 || {};
  const rawSigs = Array.isArray(rawP6.signatures) ? rawP6.signatures : [];
  const page6: CaseStudyData["page6"] = {
    ...rawP6,
    family_head: String(rawP6.family_head || rawP6.head_name || getHeadOfHouseholdName({ page2, page6: rawP6 }) || ""),
    church_records_id: String(rawP6.church_records_id || rawP6.church_id || rawP1.church_study_id || rawP1.churchStudyId || ""),
    cathedral_care_id: String(rawP6.cathedral_care_id || rawP6.care_id || rawP1.cathedral_care_id || rawP1.cathedralCareId || ""),
    church_membership_id: String(rawP6.church_membership_id || rawP6.member_id || rawP1.church_membership_id || rawP1.churchMembershipId || ""),
    from_date: String(rawP6.from_date || ""),
    to_date: String(rawP6.to_date || ""),
    from_date_day: String(rawP6.from_date_day ?? splitDateParts(rawP6.from_date).day),
    from_date_month: String(rawP6.from_date_month ?? splitDateParts(rawP6.from_date).month),
    from_date_year: String(rawP6.from_date_year ?? splitDateParts(rawP6.from_date).year),
    to_date_day: String(rawP6.to_date_day ?? splitDateParts(rawP6.to_date).day),
    to_date_month: String(rawP6.to_date_month ?? splitDateParts(rawP6.to_date).month),
    to_date_year: String(rawP6.to_date_year ?? splitDateParts(rawP6.to_date).year),
    aid_ledger: Array.isArray(rawP6.aid_ledger)
      ? rawP6.aid_ledger.map((e: any, idx: number) => ({
        id: String(e.id || idx + 1),
        aid_type: String(e.aid_type || ""),
        amount: String(e.amount ?? ""),
        entity: String(e.entity || ""),
        date: String(e.date || ""),
        recipient_signature: String(e.recipient_signature || "")
      }))
      : [],
    signatures: [
      String(rawSigs[0] || ""),
      String(rawSigs[1] || ""),
      String(rawSigs[2] || "")
    ]
  };

  // Extra pages normalization
  // Always kept in the order: ledgers → ID cards → birth certificates (older files are reordered).
  const rawExtraPages: any[] = Array.isArray(raw.extra_pages)
    ? sortExtraPages(raw.extra_pages.filter((ep: any) => ep && typeof ep === "object"))
    : [];
  let ledgerNo = 1;
  let idCardsNo = 0;
  let birthCertsNo = 0;
  const extra_pages: ExtraPage[] = rawExtraPages.map((ep: any, idx: number) => {
    if (ep.type === "id_cards") {
      idCardsNo++;
      const imgs = Array.isArray(ep.images) ? ep.images.map((img: any) => img || undefined) : [];
      while (imgs.length < 8) imgs.push(undefined);
      return {
        id: String(ep.id || `extra-id-${idx}`),
        type: "id_cards",
        title: String(ep.title || (idCardsNo === 1 ? "صفحة البطايق" : `صفحة البطايق (${idCardsNo})`)),
        images: imgs.slice(0, 8),
        labels: Array.isArray(ep.labels) && ep.labels.length > 0 ? ep.labels : [...ID_CARD_LABELS]
      } as ExtraIdCardsPage;
    } else if (ep.type === "birth_certs") {
      birthCertsNo++;
      const imgs = Array.isArray(ep.images) ? [ep.images[0] || undefined, ep.images[1] || undefined] : [undefined, undefined];
      return {
        id: String(ep.id || `extra-bc-${idx}`),
        type: "birth_certs",
        title: String(ep.title || (birthCertsNo === 1 ? "شهادات الميلاد" : `شهادات الميلاد (${birthCertsNo})`)),
        images: imgs,
        labels: (Array.isArray(ep.labels) && ep.labels.length > 0 && !String(ep.labels[0]).includes("يمين") && !String(ep.labels[0]).includes("شمال"))
          ? ep.labels
          : [BIRTH_CERT_LABELS[0], BIRTH_CERT_LABELS[1]]
      } as ExtraBirthCertsPage;
    } else {
      ledgerNo++;
      return {
        id: String(ep.id || `extra-ledger-${idx}`),
        type: "duplicated_ledger",
        title: String(ep.title || `سجل الصرف (متابعة ${ledgerNo})`),
        // A ledger never inherits page 6's own aid rows
        page6Data: ep.page6Data ? { ...page6, aid_ledger: [], ...ep.page6Data } : { ...page6, aid_ledger: [] }
      } as DuplicatedLedgerPage;
    }
  });

  return {
    ...raw, // Preserves all root-level layout fields like "الدخل الشهري - معاش", "الدخل الشهري - كشك", etc.
    husband_id_image: raw.husband_id_image,
    husband_id_back_image: raw.husband_id_back_image,
    wife_id_image: raw.wife_id_image,
    wife_id_back_image: raw.wife_id_back_image,
    ["الدخل الشهري - معاش"]: pensionVal,
    page1: { ...rawP1, ...page1 },
    page2: { ...rawP2, ...page2 },
    page3: { ...rawP3, ...page3 },
    page4: { ...rawP4, ...page4 },
    page5: { ...rawP5, ...page5 },
    page6: { ...rawP6, ...page6 },
    extra_pages
  };
}

// ---------------------------------------------------------------------------
// Derived fields that follow other pages
// ---------------------------------------------------------------------------

/**
 * A field that mirrors a source field keeps following it while it still shows the source's
 * previous value (or is empty); once someone typed something different, it is left alone.
 */
function followLinked(current: unknown, prevSource: string, nextSource: string): string {
  const cur = current == null ? "" : String(current);
  if (prevSource === nextSource) return cur;
  if (!cur || cur === prevSource) return nextSource;
  return cur;
}

function statusOf(person: { status?: string } | undefined | null): string {
  return person?.status || "present";
}

/**
 * Keeps page 6 and every duplicated ledger in step with the rest of the case:
 * - head of household follows the spouses on page 2 (a spouse status change always re-derives it)
 * - the three family/record IDs follow page 1
 * Fields edited by hand on page 6 are preserved. Returns `next` itself when nothing changed.
 */
export function syncDerivedFields(prev: CaseStudyData, next: CaseStudyData): CaseStudyData {
  const prevHead = getSpouseHeadOfHouseholdName(prev);
  const nextHead = getSpouseHeadOfHouseholdName(next);
  const statusChanged =
    statusOf(prev.page2?.husband) !== statusOf(next.page2?.husband) ||
    statusOf(prev.page2?.wife) !== statusOf(next.page2?.wife);

  const p1Prev: Partial<CaseStudyData["page1"]> = prev.page1 || {};
  const p1Next: Partial<CaseStudyData["page1"]> = next.page1 || {};

  const syncPage6 = <T extends Partial<CaseStudyData["page6"]>>(p6: T | undefined): T | undefined => {
    if (!p6) return p6;
    const family_head = statusChanged && nextHead ? nextHead : followLinked(p6.family_head, prevHead, nextHead);
    const church_records_id = followLinked(p6.church_records_id, p1Prev.church_study_id || "", p1Next.church_study_id || "");
    const cathedral_care_id = followLinked(p6.cathedral_care_id, p1Prev.cathedral_care_id || "", p1Next.cathedral_care_id || "");
    const church_membership_id = followLinked(p6.church_membership_id, p1Prev.church_membership_id || "", p1Next.church_membership_id || "");
    const unchanged =
      family_head === (p6.family_head ?? "") &&
      church_records_id === (p6.church_records_id ?? "") &&
      cathedral_care_id === (p6.cathedral_care_id ?? "") &&
      church_membership_id === (p6.church_membership_id ?? "");
    if (unchanged) return p6;
    return {
      ...p6,
      family_head,
      // `head_name` is an older alias of `family_head`; keep it identical so it never shows a stale name
      ...("head_name" in p6 ? { head_name: family_head } : {}),
      church_records_id,
      cathedral_care_id,
      church_membership_id
    };
  };

  const page6 = syncPage6(next.page6);
  let extraChanged = false;
  const extra_pages = next.extra_pages?.map((ep) => {
    if (ep.type !== "duplicated_ledger") return ep;
    const synced = syncPage6(ep.page6Data);
    if (synced === ep.page6Data) return ep;
    extraChanged = true;
    return { ...ep, page6Data: synced as CaseStudyData["page6"] };
  });

  if (page6 === next.page6 && !extraChanged) return next;
  return {
    ...next,
    page6: page6 as CaseStudyData["page6"],
    ...(extraChanged ? { extra_pages } : {})
  };
}

/**
 * Merges an edit coming from the document canvas into the case and re-derives everything that
 * depends on it (church lock, page 4 totals, page 6 links).
 */
export function applyCaseUpdate(
  prev: CaseStudyData,
  updated: Partial<CaseStudyData>,
  { lockedChurchName = null }: { lockedChurchName?: string | null } = {}
): CaseStudyData {
  let next: CaseStudyData = { ...prev, ...updated };
  if (lockedChurchName && next.page1 && next.page1.church_name !== lockedChurchName) {
    next.page1 = { ...next.page1, church_name: lockedChurchName };
  }
  const hasPage4RelatedChanges = Boolean(
    updated.page4 ||
    updated.page2?.husband?.salary !== undefined ||
    updated.page2?.wife?.salary !== undefined ||
    Object.keys(updated).some((k) => k.startsWith("الدخل الشهري"))
  );
  if (hasPage4RelatedChanges && next.page4) {
    next.page4 = recalculatePage4Totals(next.page4, next);
  }
  return syncDerivedFields(prev, next);
}

/** True when two saved cases hold the same content once normalized (used to skip pointless recovery prompts). */
export function isSameCaseContent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  try {
    return stableStringify(sanitizeAndMergeCaseData(a)) === stableStringify(sanitizeAndMergeCaseData(b));
  } catch {
    return false;
  }
}

/** JSON with object keys sorted, so key order never makes equal cases look different. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.keys(v)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = (v as Record<string, unknown>)[k];
          return acc;
        }, {});
    }
    return v;
  });
}
