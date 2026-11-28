import type {
  CaseStudyData,
  DuplicatedLedgerPage,
  ExtraBirthCertsPage,
  ExtraIdCardsPage,
  ExtraPage
} from "../types/schema";

/**
 * Extra pages always follow this order after the 6 base pages, in the app and in the PDF:
 * 1. Duplicated monthly ledgers (سجل الصرف)  2. ID cards (البطايق)  3. Birth certificates (شهادات الميلاد)
 */
export const EXTRA_PAGE_ORDER: Record<ExtraPage["type"], number> = {
  duplicated_ledger: 0,
  id_cards: 1,
  birth_certs: 2
};

export const BASE_PAGE_COUNT = 6;

export const ID_CARD_LABELS = [
  "بطاقة 1 (الوجه)", "بطاقة 1 (الظهر)",
  "بطاقة 2 (الوجه)", "بطاقة 2 (الظهر)",
  "بطاقة 3 (الوجه)", "بطاقة 3 (الظهر)",
  "بطاقة 4 (الوجه)", "بطاقة 4 (الظهر)"
];

export const BIRTH_CERT_LABELS = ["شهادة 1", "شهادة 2"];

function rankOf(page: { type?: string } | null | undefined): number {
  const rank = EXTRA_PAGE_ORDER[(page?.type || "") as ExtraPage["type"]];
  return rank === undefined ? 99 : rank;
}

/** Stable sort into ledger → ID cards → birth certificates, keeping the order within each group. */
export function sortExtraPages<T extends { type?: string }>(pages: T[] | undefined | null): T[] {
  if (!Array.isArray(pages)) return [];
  return pages
    .map((page, index) => ({ page, index }))
    .sort((a, b) => rankOf(a.page) - rankOf(b.page) || a.index - b.index)
    .map((entry) => entry.page);
}

/**
 * Inserts a page at the end of its own group (so the overall order is preserved) and returns
 * the new list plus the index the page landed at.
 */
export function insertExtraPage(pages: ExtraPage[] | undefined, page: ExtraPage): { pages: ExtraPage[]; index: number } {
  const ordered = sortExtraPages(pages || []);
  const rank = rankOf(page);
  let index = ordered.length;
  for (let i = 0; i < ordered.length; i++) {
    if (rankOf(ordered[i]) > rank) {
      index = i;
      break;
    }
  }
  const next = [...ordered.slice(0, index), page, ...ordered.slice(index)];
  return { pages: next, index };
}

/** Converts an index inside extra_pages to the page number shown in the app (7, 8, ...). */
export function extraIndexToPageNumber(index: number): number {
  return BASE_PAGE_COUNT + 1 + index;
}

function countOfType(pages: ExtraPage[] | undefined, type: ExtraPage["type"]): number {
  return (pages || []).filter((p) => p?.type === type).length;
}

function uniqueId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * A new monthly ledger page (continuation of page 6). Header data (family head and the three IDs)
 * is copied from the most recent ledger; dates and the aid rows always start empty.
 */
export function createLedgerPage(data: Pick<CaseStudyData, "page6" | "extra_pages">): DuplicatedLedgerPage {
  const ledgers = (data.extra_pages || []).filter((p): p is DuplicatedLedgerPage => p?.type === "duplicated_ledger");
  const source = ledgers.length > 0 ? ledgers[ledgers.length - 1].page6Data : data.page6;
  return {
    id: uniqueId("duplicated_ledger"),
    type: "duplicated_ledger",
    // The base page 6 is ledger no. 1, so the first extra ledger is "متابعة 2"
    title: `سجل الصرف (متابعة ${ledgers.length + 2})`,
    page6Data: {
      ...(source || {}),
      from_date: "",
      to_date: "",
      from_date_day: "",
      from_date_month: "",
      from_date_year: "",
      to_date_day: "",
      to_date_month: "",
      to_date_year: "",
      aid_ledger: []
    } as any
  };
}

export function createIdCardsPage(existing?: ExtraPage[]): ExtraIdCardsPage {
  const count = countOfType(existing, "id_cards");
  return {
    id: uniqueId("id_cards"),
    type: "id_cards",
    title: count === 0 ? "صفحة البطايق" : `صفحة البطايق (${count + 1})`,
    images: Array(8).fill(undefined),
    labels: [...ID_CARD_LABELS]
  };
}

export function createBirthCertsPage(existing?: ExtraPage[]): ExtraBirthCertsPage {
  const count = countOfType(existing, "birth_certs");
  return {
    id: uniqueId("birth_certs"),
    type: "birth_certs",
    title: count === 0 ? "شهادات الميلاد" : `شهادات الميلاد (${count + 1})`,
    images: [undefined, undefined],
    labels: [BIRTH_CERT_LABELS[0], BIRTH_CERT_LABELS[1]]
  };
}
