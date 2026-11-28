import { describe, expect, test } from "bun:test";
import {
  createBirthCertsPage,
  createIdCardsPage,
  createLedgerPage,
  extraIndexToPageNumber,
  insertExtraPage,
  sortExtraPages
} from "../src/utils/extraPages";
import { getCleanInitialState } from "../src/utils/caseData";
import type { CaseStudyData, ExtraPage } from "../src/types/schema";

const types = (pages: ExtraPage[] | undefined) => (pages || []).map((p) => p.type);

function addPage(data: CaseStudyData, page: ExtraPage): { data: CaseStudyData; pageNo: number } {
  const { pages, index } = insertExtraPage(data.extra_pages, page);
  return { data: { ...data, extra_pages: pages }, pageNo: extraIndexToPageNumber(index) };
}

describe("duplicate ledger button (تكرار سجل الصرف)", () => {
  test("after adding birth certificates it adds a LEDGER, not another birth-certificate page", () => {
    let data = getCleanInitialState();
    data = addPage(data, createBirthCertsPage(data.extra_pages)).data;
    const result = addPage(data, createLedgerPage(data));
    expect(types(result.data.extra_pages)).toEqual(["duplicated_ledger", "birth_certs"]);
    // The new ledger is placed before the birth certificates → page 7
    expect(result.pageNo).toBe(7);
  });

  test("after adding ID cards it adds a LEDGER, not another ID-cards page", () => {
    let data = getCleanInitialState();
    data = addPage(data, createIdCardsPage(data.extra_pages)).data;
    const result = addPage(data, createLedgerPage(data));
    expect(types(result.data.extra_pages)).toEqual(["duplicated_ledger", "id_cards"]);
  });

  test("ledgers are numbered as continuations of page 6", () => {
    let data = getCleanInitialState();
    const first = createLedgerPage(data);
    data = addPage(data, first).data;
    const second = createLedgerPage(data);
    expect(first.title).toBe("سجل الصرف (متابعة 2)");
    expect(second.title).toBe("سجل الصرف (متابعة 3)");
  });

  test("a new ledger copies the header from the latest ledger but starts with empty dates and rows", () => {
    const data = getCleanInitialState();
    data.page6 = {
      ...data.page6,
      family_head: "سمير",
      church_records_id: "55",
      from_date: "2026-01-01",
      to_date: "2026-12-31",
      aid_ledger: [{ id: "1", aid_type: "شهرية", amount: "500", entity: "الكنيسة", date: "", recipient_signature: "" }]
    };
    const ledger = createLedgerPage(data);
    expect(ledger.page6Data.family_head).toBe("سمير");
    expect(ledger.page6Data.church_records_id).toBe("55");
    expect(ledger.page6Data.from_date).toBe("");
    expect(ledger.page6Data.to_date).toBe("");
    expect(ledger.page6Data.aid_ledger).toEqual([]);
  });
});

describe("extra page ordering: ledgers → ID cards → birth certificates", () => {
  test("pages added in any order end up grouped in the fixed order", () => {
    let data = getCleanInitialState();
    data = addPage(data, createBirthCertsPage(data.extra_pages)).data;
    data = addPage(data, createIdCardsPage(data.extra_pages)).data;
    data = addPage(data, createLedgerPage(data)).data;
    data = addPage(data, createIdCardsPage(data.extra_pages)).data;
    data = addPage(data, createLedgerPage(data)).data;
    expect(types(data.extra_pages)).toEqual([
      "duplicated_ledger",
      "duplicated_ledger",
      "id_cards",
      "id_cards",
      "birth_certs"
    ]);
  });

  test("the page number returned is the page the new page actually landed on", () => {
    let data = getCleanInitialState();
    data = addPage(data, createLedgerPage(data)).data; // 7
    data = addPage(data, createBirthCertsPage(data.extra_pages)).data; // 8
    const r = addPage(data, createIdCardsPage(data.extra_pages)); // goes between → 8
    expect(r.pageNo).toBe(8);
    expect(r.data.extra_pages![r.pageNo - 7].type).toBe("id_cards");
  });

  test("sorting is stable within a group", () => {
    const pages = [
      { type: "birth_certs", id: "b1" },
      { type: "duplicated_ledger", id: "l1" },
      { type: "birth_certs", id: "b2" },
      { type: "duplicated_ledger", id: "l2" }
    ];
    expect(sortExtraPages(pages).map((p) => p.id)).toEqual(["l1", "l2", "b1", "b2"]);
  });

  test("second ID-cards and birth-certificate pages get numbered titles", () => {
    let data = getCleanInitialState();
    const id1 = createIdCardsPage(data.extra_pages);
    data = addPage(data, id1).data;
    const id2 = createIdCardsPage(data.extra_pages);
    expect(id1.title).toBe("صفحة البطايق");
    expect(id2.title).toBe("صفحة البطايق (2)");
    expect(id2.images).toHaveLength(8);
    const bc = createBirthCertsPage([]);
    expect(bc.images).toHaveLength(2);
  });

  test("ids are unique even when created in the same millisecond", () => {
    const ids = new Set(Array.from({ length: 50 }, () => createIdCardsPage([]).id));
    expect(ids.size).toBe(50);
  });
});
