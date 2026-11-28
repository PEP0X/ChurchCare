import { describe, expect, test } from "bun:test";
import {
  calculateBudgetBalance,
  calculateFamilyMembersIncome,
  calculateMiddleTableProjectsSum,
  formatCurrencyValue,
  parseNumericValue,
  recalculatePage4Totals
} from "../src/utils/page4Calculations";
import { getCleanInitialState, sanitizeAndMergeCaseData } from "../src/utils/caseData";
import { applyFieldChange } from "../src/utils/fieldBindings";

describe("parseNumericValue", () => {
  test.each([
    ["1500", 1500],
    ["١٥٠٠", 1500],
    ["1,500", 1500],
    ["١٬٥٠٠", 1500],
    ["12.5", 12.5],
    ["١٢٫٥", 12.5],
    ["1500 ج.م", 1500],
    ["ج.م 1500", 1500],
    ["", 0],
    ["لا يوجد", 0],
    [null, 0],
    [undefined, 0],
    [250, 250],
    [NaN, 0]
  ] as [any, number][])("%p → %p", (input, expected) => {
    expect(parseNumericValue(input)).toBe(expected);
  });
});

describe("formatCurrencyValue", () => {
  test("formats positive totals and blanks zero/negative", () => {
    expect(formatCurrencyValue(1500.4)).toBe("1500 ج.م");
    expect(formatCurrencyValue(0)).toBe("");
    expect(formatCurrencyValue(-5)).toBe("");
  });
});

describe("page 4 totals", () => {
  test("church aid rows sum into total_church_aid and the income church_aid line", () => {
    const d = getCleanInitialState();
    d.page4.church_aid = [
      { id: "1", church_name: "أ", value: 300, purpose: "" },
      { id: "2", church_name: "ب", value: "200" as any, purpose: "" }
    ];
    const p4 = recalculatePage4Totals(d.page4, d);
    expect(p4.total_church_aid).toBe(500);
    expect(p4.income.church_aid).toBe("500");
    expect(p4.income.total_income).toBe("500 ج.م");
  });

  test("husband + wife salaries fill base_salary, and clearing them clears it", () => {
    let d = getCleanInitialState();
    d.page2.husband.salary = "3000";
    d.page2.wife.salary = "1000";
    let p4 = recalculatePage4Totals(d.page4, d);
    expect(p4.income.base_salary).toBe("4000");
    d = { ...d, page4: p4, page2: { ...d.page2, husband: { ...d.page2.husband, salary: "" }, wife: { ...d.page2.wife, salary: "" } } };
    p4 = recalculatePage4Totals(d.page4, d);
    expect(p4.income.base_salary).toBe("");
  });

  test("expenses total", () => {
    const d = getCleanInitialState();
    d.page4.expenses = { ...d.page4.expenses, living_basics: "1000", rent: "٥٠٠", phone: "50" };
    expect(recalculatePage4Totals(d.page4, d).expenses.total_expenses).toBe("1550 ج.م");
  });

  test("micro-projects take the first filled spelling of each project only once", () => {
    const sum = calculateMiddleTableProjectsSum({
      "الدخل الشهري - انابيب بوتوجاز": "100",
      "الدخل الشهري - أنابيب": "100", // alternate spelling of the same project, must not add twice
      "الدخل الشهري - كشك": "50"
    });
    expect(sum).toBe(150);
  });

  test("budget balance reports a deficit", () => {
    const b = calculateBudgetBalance({
      income: { church_aid: "", medical_aid: "", study_aid: "", base_salary: "1000", side_project: "", relatives_aid: "", total_income: "" },
      expenses: { living_basics: "1500", utilities: "", phone: "", rent: "", medical: "", education: "", total_expenses: "" }
    } as any);
    expect(b.isDeficit).toBe(true);
    expect(b.deficitNum).toBe(500);
  });
});

describe("other residents' income is counted once (bug: it was counted twice)", () => {
  test("typing an income for resident 1 on page 3 adds it once to relatives_aid", () => {
    const d = getCleanInitialState();
    const updated = applyFieldChange(d, "page3.other_members[1].income", "500")!;
    expect(calculateFamilyMembersIncome(updated)).toBe(500);
    expect(updated.page4.income.relatives_aid).toBe("500");
    expect(updated.page4.income.total_income).toBe("500 ج.م");
  });

  test("after saving and reopening the file the income is still counted once", () => {
    const d = applyFieldChange(getCleanInitialState(), "page3.other_members[1].income", "500")!;
    const reopened = sanitizeAndMergeCaseData(JSON.parse(JSON.stringify(d)));
    expect(calculateFamilyMembersIncome(reopened)).toBe(500);
    expect(reopened.page4.income.relatives_aid).toBe("500");
  });

  test("children income + residents income + relatives aid", () => {
    let d = getCleanInitialState();
    d = applyFieldChange(d, "page3.family_members[0].income", "200")!;
    d = applyFieldChange(d, "page3.other_members[2].income", "300")!;
    d = applyFieldChange(d, "الدخل الشهري - مساعدات احد الافراد", "100")!;
    expect(d.page4.income.relatives_aid).toBe("600");
  });

  test("clearing a resident's income removes it from the total", () => {
    let d = applyFieldChange(getCleanInitialState(), "page3.other_members[1].income", "500")!;
    d = applyFieldChange(d, "page3.other_members[1].income", "")!;
    expect(d.page4.income.relatives_aid).toBe("");
    expect(d.page4.income.total_income).toBe("");
  });

  test("legacy files with only other_persons still count", () => {
    expect(calculateFamilyMembersIncome({ page3: { other_persons: [{ id: "1", income: "400" }] } })).toBe(400);
  });
});
