import { describe, expect, test } from "bun:test";
import {
  applyCaseUpdate,
  countEmbeddedImages,
  getCleanInitialState,
  isMockTestData,
  isSameCaseContent,
  sanitizeAndMergeCaseData,
  splitDateParts
} from "../src/utils/caseData";
import { applyFieldChange, getValueByPath, setValueByPath } from "../src/utils/fieldBindings";
import type { CaseStudyData } from "../src/types/schema";
import { insertExtraPage, createLedgerPage } from "../src/utils/extraPages";

const VALID_NID = "28504121401235";

/** One edit exactly as the UI does it: canvas applyFieldChange → App applyCaseUpdate. */
function edit(state: CaseStudyData, binding: string, value: any, lockedChurchName: string | null = null): CaseStudyData {
  const fromCanvas = applyFieldChange(state, binding, value, { lockedChurchName });
  if (!fromCanvas) return state;
  return applyCaseUpdate(state, fromCanvas, { lockedChurchName });
}

function type(state: CaseStudyData, binding: string, text: string): CaseStudyData {
  let s = state;
  for (let i = 1; i <= text.length; i++) s = edit(s, binding, text.slice(0, i));
  return s;
}

function withLedger(state: CaseStudyData): CaseStudyData {
  return { ...state, extra_pages: insertExtraPage(state.extra_pages, createLedgerPage(state)).pages };
}

describe("head of household on page 6", () => {
  test("follows the husband's name while typing", () => {
    const s = type(getCleanInitialState(), "page2.husband.name", "سمير");
    expect(s.page6.family_head).toBe("سمير");
    expect(getValueByPath(s, "page6.family_head")).toBe("سمير");
  });

  test("is cleared when the spouse name is deleted (bug: the old name stayed)", () => {
    let s = type(getCleanInitialState(), "page2.husband.name", "سمير");
    s = edit(s, "page2.husband.name", "");
    expect(s.page6.family_head).toBe("");
    expect(getValueByPath(s, "page6.family_head")).toBe("");
  });

  test("editing it on page 6 never overwrites the spouse names (bug: both became the typed text)", () => {
    let s = type(getCleanInitialState(), "page2.husband.name", "سمير جرجس");
    s = type(s, "page2.wife.name", "مريم فؤاد");
    s = edit(s, "page6.family_head", "سمير جرجس عبده");
    expect(s.page2.husband.name).toBe("سمير جرجس");
    expect(s.page2.wife.name).toBe("مريم فؤاد");
    expect(s.page6.family_head).toBe("سمير جرجس عبده");
  });

  test("a head of household typed by hand on page 6 is kept while other fields change", () => {
    let s = type(getCleanInitialState(), "page2.husband.name", "سمير");
    s = edit(s, "page6.family_head", "اسم مختلف");
    s = edit(s, "page2.husband.job", "عامل");
    s = edit(s, "page1.area", "القلج");
    expect(s.page6.family_head).toBe("اسم مختلف");
  });

  test("when the husband is marked deceased the wife becomes head of household", () => {
    let s = type(getCleanInitialState(), "page2.husband.name", "سمير");
    s = type(s, "page2.wife.name", "مريم");
    s = edit(s, "page2.husband.status", "deceased");
    expect(s.page6.family_head).toBe("مريم");
  });

  test("duplicated ledger pages follow the head of household too", () => {
    let s = type(getCleanInitialState(), "page2.husband.name", "سمير");
    s = withLedger(s);
    s = type(s, "page2.husband.name", "سميرة");
    const ledger = s.extra_pages![0] as any;
    expect(ledger.page6Data.family_head).toBe("سميرة");
  });
});

describe("page 1 IDs flow to page 6 and ledgers", () => {
  test("study ID typed on page 1 appears on page 6 and in ledgers", () => {
    let s = withLedger(getCleanInitialState());
    s = type(s, "page1.church_study_id", "784");
    expect(s.page6.church_records_id).toBe("784");
    expect((s.extra_pages![0] as any).page6Data.church_records_id).toBe("784");
  });

  test("clearing the study ID on page 1 clears page 6 (bug: old ID stayed)", () => {
    let s = type(getCleanInitialState(), "page1.church_study_id", "784");
    s = edit(s, "page1.church_study_id", "");
    expect(s.page6.church_records_id).toBe("");
  });

  test("care and membership IDs follow page 1", () => {
    let s = type(getCleanInitialState(), "page1.cathedral_care_id", "C1");
    s = type(s, "page1.church_membership_id", "M9");
    expect(s.page6.cathedral_care_id).toBe("C1");
    expect(s.page6.church_membership_id).toBe("M9");
  });
});

describe("dates", () => {
  test("day/month/year boxes assemble the study date", () => {
    let s = getCleanInitialState();
    s = edit(s, "page1.day", "05");
    s = edit(s, "page1.month", "11");
    s = edit(s, "page1.year", "2026");
    expect(s.page1.study_date).toBe("2026-11-05");
  });

  test("a cleared year stays cleared (bug: it reappeared from the combined date)", () => {
    let s = getCleanInitialState();
    s = { ...s, page1: { ...s.page1, day: "", month: "", year: "", study_date: "" } };
    s = edit(s, "page1.year", "2026");
    s = edit(s, "page1.year", "");
    expect(getValueByPath(s, "page1.year")).toBe("");
    expect(s.page1.study_date).toBe("");
  });

  test("ledger period dates on page 6 assemble and clear the same way", () => {
    let s = getCleanInitialState();
    s = edit(s, "page6.from_date_year", "2026");
    expect(s.page6.from_date).toBe("2026--");
    s = edit(s, "page6.from_date_year", "");
    expect(s.page6.from_date).toBe("");
  });

  test("older files with only the combined date get their day/month/year boxes", () => {
    const s = sanitizeAndMergeCaseData({ page1: { study_date: "2025/03/09" }, page6: { from_date: "01/02/2026" } });
    expect([s.page1.day, s.page1.month, s.page1.year]).toEqual(["09", "03", "2025"]);
    expect([s.page6.from_date_day, s.page6.from_date_month, s.page6.from_date_year]).toEqual(["01", "02", "2026"]);
    // editing one box keeps the other two
    const edited = edit(s, "page1.day", "10");
    expect(edited.page1.study_date).toBe("2025-03-10");
  });

  test("splitDateParts handles both orders", () => {
    expect(splitDateParts("2026-11-28")).toEqual({ year: "2026", month: "11", day: "28" });
    expect(splitDateParts("28/11/2026")).toEqual({ day: "28", month: "11", year: "2026" });
    expect(splitDateParts("bad")).toEqual({ day: "", month: "", year: "" });
  });
});

describe("spouse status and name", () => {
  test("typing 'المرحوم' in the husband's name marks him deceased", () => {
    const s = type(getCleanInitialState(), "page2.husband.name", "المرحوم سمير");
    expect(s.page2.husband.status).toBe("deceased");
  });

  test("marking an unnamed husband deceased fills 'متوفي', and back to present clears it", () => {
    let s = edit(getCleanInitialState(), "page2.husband.status", "deceased");
    expect(s.page2.husband.name).toBe("متوفي");
    s = edit(s, "page2.husband.status", "present");
    expect(s.page2.husband.name).toBe("");
  });
});

describe("church name locked by license", () => {
  test("cannot be edited", () => {
    const s = getCleanInitialState("كنيسة العذراء");
    expect(applyFieldChange(s, "page1.church_name", "كنيسة أخرى", { lockedChurchName: "كنيسة العذراء" })).toBeNull();
  });

  test("is restored on every update", () => {
    const s = { ...getCleanInitialState(), page1: { ...getCleanInitialState().page1, church_name: "خطأ" } };
    expect(applyCaseUpdate(s, {}, { lockedChurchName: "كنيسة العذراء" }).page1.church_name).toBe("كنيسة العذراء");
  });
});

describe("setValueByPath / getValueByPath", () => {
  test("writes nested and array paths immutably", () => {
    const s = getCleanInitialState();
    const out = setValueByPath(s, "page3.family_members[1].name", "مينا");
    expect(out.page3.family_members[1].name).toBe("مينا");
    expect(s.page3.family_members).toEqual([]); // original untouched
    expect(out.page2).toBe(s.page2); // untouched branches are shared, not copied
  });

  test("other residents: row number on the page maps to the stored list", () => {
    let s = edit(getCleanInitialState(), "page3.other_members[1].name", "عمة");
    expect(getValueByPath(s, "page3.family_other_members[1].name")).toBe("عمة");
    expect(s.page3.other_persons![0].name).toBe("عمة");
  });

  test("pension written in the middle table syncs to page 4", () => {
    const s = edit(getCleanInitialState(), "الدخل الشهري - معاش", "900");
    expect((s.page4 as any).pension).toBe("900");
    expect(s.page4.income.side_project).toBe("900");
  });
});

describe("loading saved files (sanitizeAndMergeCaseData)", () => {
  test("loading is stable: loading a loaded case changes nothing", () => {
    let s = type(getCleanInitialState(), "page2.husband.name", "سمير");
    s = edit(s, "page3.other_members[1].income", "500");
    s = withLedger(s);
    const once = sanitizeAndMergeCaseData(JSON.parse(JSON.stringify(s)));
    const twice = sanitizeAndMergeCaseData(JSON.parse(JSON.stringify(once)));
    expect(isSameCaseContent(once, twice)).toBe(true);
    expect(JSON.parse(JSON.stringify(twice))).toEqual(JSON.parse(JSON.stringify(once)));
  });

  test("older files with out-of-order extra pages are reordered", () => {
    const s = sanitizeAndMergeCaseData({
      extra_pages: [
        { type: "birth_certs", id: "b" },
        { type: "id_cards", id: "i" },
        { type: "duplicated_ledger", id: "l" }
      ]
    });
    expect(s.extra_pages!.map((p) => p.id)).toEqual(["l", "i", "b"]);
  });

  test("broken extra-page entries are dropped instead of crashing", () => {
    const s = sanitizeAndMergeCaseData({ extra_pages: [null, 5, "x", { type: "id_cards" }] });
    expect(s.extra_pages!.map((p) => p.type)).toEqual(["id_cards"]);
  });

  test("a ledger without its own rows does not inherit page 6's aid rows", () => {
    const s = sanitizeAndMergeCaseData({
      page6: { aid_ledger: [{ aid_type: "شهرية", amount: "500" }] },
      extra_pages: [{ type: "duplicated_ledger", page6Data: { family_head: "س" } }]
    });
    expect((s.extra_pages![0] as any).page6Data.aid_ledger).toEqual([]);
  });

  test("legacy keys (Page1/camelCase) are read", () => {
    const s = sanitizeAndMergeCaseData({ Page1: { churchStudyId: "12", churchName: "ك" }, page2: { husband: { nationalId: VALID_NID } } });
    expect(s.page1.church_study_id).toBe("12");
    expect(s.page1.church_name).toBe("ك");
    expect(s.page2.husband.national_id).toBe(VALID_NID);
  });

  test("invalid input gives a fresh empty case that is safe to change", () => {
    const a = sanitizeAndMergeCaseData(null);
    const b = sanitizeAndMergeCaseData([]);
    a.page2.husband.name = "x";
    expect(b.page2.husband.name).toBe("");
  });

  test("ID card pages always have 8 slots", () => {
    const s = sanitizeAndMergeCaseData({ extra_pages: [{ type: "id_cards", images: ["a"] }] });
    expect((s.extra_pages![0] as any).images).toHaveLength(8);
  });
});

describe("helpers", () => {
  test("countEmbeddedImages counts main and extra-page images", () => {
    const s = getCleanInitialState();
    s.husband_id_image = "data:x";
    s.extra_pages = [{ id: "1", type: "id_cards", title: "", images: ["data:a", undefined, "data:b"] }];
    expect(countEmbeddedImages(s)).toBe(3);
  });

  test("isMockTestData detects the old demo case only", () => {
    expect(isMockTestData({ page2: { husband: { name: "مينا حنا الله جرجس" } } })).toBe(true);
    expect(isMockTestData(getCleanInitialState())).toBe(false);
  });

  test("isSameCaseContent ignores key order", () => {
    expect(isSameCaseContent({ page1: { area: "a", day: "1" } }, { page1: { day: "1", area: "a" } })).toBe(true);
    expect(isSameCaseContent({ page1: { area: "a" } }, { page1: { area: "b" } })).toBe(false);
  });
});
