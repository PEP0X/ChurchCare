import { describe, expect, test } from "bun:test";
import { parseEgyptianNationalId } from "../src/hooks/useNationalId";
import {
  getCaseStudyDisplayName,
  getCaseStudyFileName,
  getEffectiveHusbandDisplayName,
  getHeadOfHouseholdName,
  getHusbandStatusLabel,
  getSpouseHeadOfHouseholdName,
  isHusbandAbsent,
  isWifeAbsent
} from "../src/utils/caseStudyUtils";
import {
  generateCaseRecordId,
  normalizeArabicText,
  searchRecentCases,
  toLatinDigits,
  type RecentCaseRecord
} from "../src/services/caseLibraryService";
import { buildBatchPdfPaths, mergeBatchItems, parseCaseFileContent, toSafeFileName } from "../src/services/batchExportService";
import { isDraftWorthRecovering } from "../src/services/autoRecoveryService";
import { getCleanInitialState } from "../src/utils/caseData";

describe("Egyptian national ID", () => {
  test("a valid ID is decoded", () => {
    const info = parseEgyptianNationalId("28504121401235");
    expect(info.isValid).toBe(true);
    expect(info.birthDate).toBe("1985-04-12");
    expect(info.gender).toBe("ذكر");
    expect(info.governorate).toBe("القليوبية");
  });

  test("Arabic digits are accepted", () => {
    expect(parseEgyptianNationalId("٢٨٥٠٤١٢١٤٠١٢٣٥").isValid).toBe(true);
  });

  test("legacy governorate code 06 (6th of October) is accepted", () => {
    const info = parseEgyptianNationalId("30901010602019");
    expect(info.isValid).toBe(true);
    expect(info.birthDate).toBe("2009-01-01");
    expect(info.gender).toBe("ذكر");
    expect(info.governorate).toBe("6 أكتوبر");
  });

  test("incomplete, too long and wrong check digit are rejected with a message", () => {
    expect(parseEgyptianNationalId("2850412").errorMessage).toContain("غير مكتمل");
    expect(parseEgyptianNationalId("285041214012350").errorMessage).toContain("14");
    const bad = parseEgyptianNationalId("28504121401234");
    expect(bad.isValid).toBe(false);
    expect(bad.errorMessage).toBeTruthy();
  });

  test("empty is not an error", () => {
    expect(parseEgyptianNationalId("").errorMessage).toBeUndefined();
  });
});

describe("spouse status and head of household rules", () => {
  const husband = (over: any = {}) => ({ ...getCleanInitialState().page2.husband, name: "سمير", ...over });
  const wife = (over: any = {}) => ({ ...getCleanInitialState().page2.wife, name: "مريم", ...over });
  const caseWith = (h: any, w: any, head = "") => ({ page2: { husband: h, wife: w }, page6: { family_head: head } } as any);

  test("husband present → husband", () => {
    expect(getHeadOfHouseholdName(caseWith(husband(), wife()))).toBe("سمير");
  });
  test("husband absent → wife", () => {
    expect(getHeadOfHouseholdName(caseWith(husband({ status: "traveler" }), wife()))).toBe("مريم");
  });
  test("no names → page 6 value; spouse-only variant ignores page 6", () => {
    const c = caseWith(husband({ name: "" }), wife({ name: "" }), "يدوي");
    expect(getHeadOfHouseholdName(c)).toBe("يدوي");
    expect(getSpouseHeadOfHouseholdName(c)).toBe("");
  });
  test("custom status label and display name", () => {
    const h = husband({ status: "other", custom_status: "في المستشفى" });
    expect(isHusbandAbsent(h)).toBe(true);
    expect(getHusbandStatusLabel(h)).toBe("في المستشفى");
    expect(getEffectiveHusbandDisplayName(h)).toBe("سمير (في المستشفى)");
  });
  test("wife absent detection by status", () => {
    expect(isWifeAbsent(wife({ status: "deceased" }))).toBe(true);
    expect(isWifeAbsent(wife())).toBe(false);
  });
});

describe("file names", () => {
  test("case file name removes characters Windows forbids", () => {
    const d: any = { page1: { church_study_id: "784/2026" }, page2: { husband: { name: 'سمير: "الأب"?' }, wife: {} } };
    const name = getCaseStudyFileName(d, "pdf");
    expect(name.startsWith("بحث_أخوة_الرب_784_2026_سمير")).toBe(true);
    expect(name.endsWith(".pdf")).toBe(true);
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });
  test("trailing dots and spaces are trimmed (invalid on Windows)", () => {
    const d: any = { page1: {}, page2: { husband: { name: "سمير.. " }, wife: {} } };
    expect(getCaseStudyFileName(d, "care")).toBe("بحث_اخوة_الرب_سمير.care");
  });
  test("display name", () => {
    expect(getCaseStudyDisplayName({ page1: { church_study_id: "5" } } as any)).toBe("دراسة حالة #5");
    expect(getCaseStudyDisplayName(null)).toBe("دراسة حالة جديدة");
  });
  test("toSafeFileName", () => {
    expect(toSafeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe("a_b_c_d_e_f_g_h_i_j");
    expect(toSafeFileName("name. ")).toBe("name");
  });
});

describe("batch export", () => {
  test("cases with the same name get distinct PDF paths (bug: second overwrote the first)", () => {
    const paths = buildBatchPdfPaths(
      [
        { headName: "سمير", churchStudyId: "" },
        { headName: "سمير", churchStudyId: "" },
        { headName: "سمير", churchStudyId: "12" },
        { headName: "سمير", churchStudyId: "" }
      ],
      "C:\\Users\\x\\Desktop\\"
    );
    expect(new Set(paths).size).toBe(4);
    expect(paths[1]).toEndWith("استمارة_بحث_سمير (2).pdf");
    expect(paths[0].startsWith("C:\\Users\\x\\Desktop/")).toBe(true);
  });

  test("case files are normalized like opening them in the app", () => {
    const raw = JSON.stringify({
      Page1: { churchStudyId: "9" },
      page2: { husband: { name: "سمير", salary: "1000" } },
      extra_pages: [{ type: "birth_certs" }, { type: "duplicated_ledger" }]
    });
    const item = parseCaseFileContent(raw, "C:/cases/a.care")!;
    expect(item.churchStudyId).toBe("9");
    expect(item.data.page4.income.base_salary).toBe("1000");
    expect(item.data.extra_pages!.map((p) => p.type)).toEqual(["duplicated_ledger", "birth_certs"]);
    expect(item.fileName).toBe("a.care");
  });

  test("adding cases already in the list reports the real number added", () => {
    const a = parseCaseFileContent("{}", "C:/a.care")!;
    const b = parseCaseFileContent("{}", "C:/b.care")!;
    const first = mergeBatchItems([], [a, a, b]);
    expect(first.added).toBe(2);
    const again = mergeBatchItems(first.items, [a]);
    expect(again.added).toBe(0);
    expect(again.items).toHaveLength(2);
  });

  test("invalid files are rejected", () => {
    expect(parseCaseFileContent("not json")).toBeNull();
    expect(parseCaseFileContent("[1,2]")).toBeNull();
    expect(parseCaseFileContent("5")).toBeNull();
  });
});

describe("case library search", () => {
  const rec = (over: Partial<RecentCaseRecord>): RecentCaseRecord => ({
    id: "x", headName: "", spouseName: "", nationalId: "", churchStudyId: "", cathedralCareId: "",
    churchName: "", area: "", memberCount: 1, totalIncome: "", totalExpenses: "", isPinned: false,
    lastModified: 0, data: getCleanInitialState(), ...over
  });
  const cases = [
    rec({ id: "1", headName: "أحمد إبراهيم", nationalId: "28504121401235" }),
    rec({ id: "2", headName: "مريم", churchStudyId: "784" })
  ];

  test("Arabic letter variants match (أ/ا, إ/ا)", () => {
    expect(searchRecentCases(cases, "احمد ابراهيم").map((c) => c.id)).toEqual(["1"]);
  });
  test("Arabic digits find Latin-digit IDs (bug: no match)", () => {
    expect(searchRecentCases(cases, "٢٨٥٠٤").map((c) => c.id)).toEqual(["1"]);
    expect(searchRecentCases(cases, "٧٨٤").map((c) => c.id)).toEqual(["2"]);
  });
  test("empty query returns everything", () => {
    expect(searchRecentCases(cases, "  ")).toHaveLength(2);
  });
  test("helpers", () => {
    expect(toLatinDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(normalizeArabicText("  مَرْيَم  ")).toBe("مريم");
  });
  test("record id prefers the file path, else name + national ID", () => {
    const d: any = { page2: { husband: { name: "سمير جرجس", national_id: "285" }, wife: {} }, page1: {} };
    expect(generateCaseRecordId(d, "C:/a.care")).toBe("C:/a.care");
    expect(generateCaseRecordId(d)).toBe("سمير_جرجس_285");
  });
});

describe("auto-recovery", () => {
  const draft = (data: any) => ({ id: "active_emergency_draft" as const, timestamp: 0, headName: "", nationalId: "", churchStudyId: "", data });
  test("an empty form is not worth recovering", () => {
    expect(isDraftWorthRecovering(draft({ page1: {}, page2: { husband: {}, wife: {} }, page3: {} }))).toBe(false);
  });
  test("a form with a name is", () => {
    expect(isDraftWorthRecovering(draft({ page1: {}, page2: { husband: { name: "س" }, wife: {} }, page3: {} }))).toBe(true);
  });
});
