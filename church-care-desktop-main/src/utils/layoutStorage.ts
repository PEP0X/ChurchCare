import type { DocumentLayout } from "../types/layout";
import { DEFAULT_DOCUMENT_LAYOUT } from "../config/defaultDocumentLayout";

/**
 * The document layout (field positions) is stored locally so changes made in the coordinate
 * studio persist. Bumping MASTER_LAYOUT_VERSION replaces stored layouts with the shipped default.
 * Single and batch PDF export both read the layout through here, so they always match.
 */
export const MASTER_LAYOUT_VERSION = "2026.09.16-p4-larger-fonts-v11";
const LAYOUT_KEY = "church_care_doc_layout";
const LAYOUT_VERSION_KEY = "church_care_doc_layout_version";

export function loadActiveLayout(): DocumentLayout {
  try {
    const storedVersion = localStorage.getItem(LAYOUT_VERSION_KEY);
    if (storedVersion === MASTER_LAYOUT_VERSION) {
      const saved = localStorage.getItem(LAYOUT_KEY);
      if (saved) return JSON.parse(saved);
    } else {
      localStorage.setItem(LAYOUT_VERSION_KEY, MASTER_LAYOUT_VERSION);
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(DEFAULT_DOCUMENT_LAYOUT));
    }
  } catch (e) {
    console.error("Failed to load saved layout from localStorage:", e);
  }
  return DEFAULT_DOCUMENT_LAYOUT;
}

export function saveActiveLayout(layout: DocumentLayout): boolean {
  try {
    localStorage.setItem(LAYOUT_VERSION_KEY, MASTER_LAYOUT_VERSION);
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    return true;
  } catch (e) {
    console.error("Failed to save layout to localStorage:", e);
    return false;
  }
}
