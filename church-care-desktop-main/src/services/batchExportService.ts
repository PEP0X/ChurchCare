import { CaseStudyData } from "../types/schema";
import { getHeadOfHouseholdName } from "../utils/caseStudyUtils";
import { sanitizeAndMergeCaseData } from "../utils/caseData";
import { loadActiveLayout } from "../utils/layoutStorage";

/** Makes text safe as a Windows/macOS file name (no path characters, no trailing dots/spaces). */
export function toSafeFileName(text: string): string {
  return text
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
}

/**
 * One output PDF path per case in folder mode. Two cases with the same head name and study ID
 * used to get the same path, so the second PDF silently overwrote the first; duplicates now get
 * " (2)", " (3)", ...
 */
export function buildBatchPdfPaths(items: Pick<BatchCaseItem, "headName" | "churchStudyId">[], directory: string): string[] {
  const used = new Map<string, number>();
  const dir = directory.replace(/[\\/]+$/, "");
  return items.map((item) => {
    const name = toSafeFileName(item.headName || "حالة بدون اسم") || "حالة";
    const code = item.churchStudyId ? `_${toSafeFileName(item.churchStudyId)}` : "";
    const base = `استمارة_بحث_${name}${code}`;
    const key = base.toLowerCase();
    const count = (used.get(key) || 0) + 1;
    used.set(key, count);
    const suffix = count > 1 ? ` (${count})` : "";
    return `${dir}/${base}${suffix}.pdf`;
  });
}

export interface BatchCaseItem {
  id: string;
  source: "file" | "library";
  fileName: string;
  filePath?: string;
  headName: string;
  nationalId: string;
  churchStudyId: string;
  memberCount: number;
  status: "ready" | "processing" | "done" | "error";
  errorMsg?: string;
  data: CaseStudyData;
}

export interface BatchExportOptions {
  mergeIntoSinglePdf: boolean;
  outputDirectory?: string;
  mergedFilePath?: string;
}

export interface BatchExportProgress {
  currentIndex: number;
  totalCount: number;
  currentCaseName: string;
  statusText: string;
  percent: number;
}

/**
 * Parses raw .care or .json text into a validated BatchCaseItem
 */
export function parseCaseFileContent(
  rawText: string,
  filePath?: string,
  fileName?: string
): BatchCaseItem | null {
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    // Same normalization as opening a file in the app (older formats, totals, page order)
    const data = sanitizeAndMergeCaseData(parsed) as CaseStudyData;
    const nameFromPath = filePath ? filePath.split(/[\/\\]/).pop() || "case.care" : fileName || "case.care";
    const headName = getHeadOfHouseholdName(data) || "حالة بدون اسم";
    const nationalId =
      data?.page2?.husband?.national_id || data?.page2?.wife?.national_id || "";
    const churchStudyId = data?.page1?.church_study_id || "";

    let memberCount = 0;
    if (data?.page2?.husband?.name) memberCount++;
    if (data?.page2?.wife?.name) memberCount++;
    if (Array.isArray(data?.page3?.family_members)) {
      memberCount += data.page3.family_members.filter((m) => m?.name).length;
    }
    if (Array.isArray(data?.page3?.other_persons)) {
      memberCount += data.page3.other_persons.filter((op) => op?.name).length;
    }

    return {
      id: filePath || `${headName}_${nationalId || Date.now()}`,
      source: "file",
      fileName: nameFromPath,
      filePath,
      headName,
      nationalId,
      churchStudyId,
      memberCount: Math.max(memberCount, 1),
      status: "ready",
      data
    };
  } catch (e: any) {
    console.error("Failed to parse case file content:", e);
    return null;
  }
}

/**
 * Adds cases to the batch list, skipping ones already in it (or repeated in the same pick).
 * Returns how many were really added, so the message never over-counts.
 */
export function mergeBatchItems(existing: BatchCaseItem[], incoming: BatchCaseItem[]): { items: BatchCaseItem[]; added: number } {
  const seen = new Set(existing.map((item) => item.id));
  const fresh: BatchCaseItem[] = [];
  for (const item of incoming) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    fresh.push(item);
  }
  return { items: [...existing, ...fresh], added: fresh.length };
}

/**
 * Converts a RecentCaseRecord into a BatchCaseItem
 */
export function recentRecordToBatchItem(rec: any): BatchCaseItem {
  return {
    id: rec.id,
    source: "library",
    fileName: rec.filePath ? rec.filePath.split(/[\/\\]/).pop() || `${rec.headName}.care` : `${rec.headName}.care`,
    filePath: rec.filePath || undefined,
    headName: rec.headName,
    nationalId: rec.nationalId,
    churchStudyId: rec.churchStudyId,
    memberCount: rec.memberCount,
    status: "ready",
    data: sanitizeAndMergeCaseData(rec.data)
  };
}

/**
 * Executes high-performance batch PDF export across multiple case studies
 */
export async function executeBatchExport(
  items: BatchCaseItem[],
  options: BatchExportOptions,
  onProgress: (progress: BatchExportProgress) => void
): Promise<{ success: boolean; outputPath?: string; error?: string; generatedCount: number }> {
  const isTauri =
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

  if (!isTauri) {
    return {
      success: false,
      error: "التصدير المجمّع عالي الدقة متاح حصرياً في تطبيق سطح المكتب (Desktop App) لضمان السرعة والدمج المباشر.",
      generatedCount: 0
    };
  }

  if (items.length === 0) {
    return { success: false, error: "لم يتم تحديد أي حالات للتصدير.", generatedCount: 0 };
  }

  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const tempPdfs: string[] = [];
    const totalCount = items.length;

    // The same saved layout as single-case export (including coordinate-studio edits)
    const layout: any = loadActiveLayout();

    // 🚀 ULTRA-FAST BATCH PROCESSING: Merging into single Duplex-Ready PDF
    if (options.mergeIntoSinglePdf && options.mergedFilePath) {
      onProgress({
        currentIndex: 1,
        totalCount,
        currentCaseName: "المعالجة والتصدير المجمّع",
        statusText: `جارٍ معالجة وتوليد كافة الحالات (${totalCount} حالة) بالمحرك الرسمي ودمجها للطباعة على الوجهين...`,
        percent: 35
      });

      const casesPayloads = items.map((item) => {
        const payloadObj: any = {
          data: item.data,
          layout: layout || undefined,
          output_path: undefined
        };
        return JSON.stringify(payloadObj);
      });

      const resStr = await invoke<string>("batch_export_native", {
        casesPayloads,
        mergedFilePath: options.mergedFilePath
      });

      const parsedMerge = JSON.parse(resStr);
      if (parsedMerge.error) {
        throw new Error(parsedMerge.error.message || "حدث خطأ أثناء معالجة الحالات في المحرك");
      }

      onProgress({
        currentIndex: totalCount,
        totalCount,
        currentCaseName: "اكتمل التصدير والدمج",
        statusText: `تم تصدير ودمج ${totalCount} حالة بنجاح في ملف PDF واحد جاهز للطباعة على الوجهين!`,
        percent: 100
      });

      return {
        success: true,
        generatedCount: totalCount,
        outputPath: parsedMerge.result?.merged_file_path || parsedMerge.merged_file_path || parsedMerge.file_path || options.mergedFilePath
      };
    }

    // 🚀 ULTRA-FAST BATCH PROCESSING: Individual files mode to folder
    if (!options.mergeIntoSinglePdf && options.outputDirectory) {
      onProgress({
        currentIndex: 1,
        totalCount,
        currentCaseName: "تصدير الحالات للمجلد",
        statusText: `جارٍ تجهيز وتصدير كافة الحالات (${totalCount} حالة) بالمحرك الرسمي إلى المجلد المختار...`,
        percent: 30
      });

      const targetPaths = buildBatchPdfPaths(items, options.outputDirectory);
      const casesPayloads = items.map((item, idx) => {
        const payloadObj: any = {
          data: item.data,
          layout: layout || undefined,
          output_path: targetPaths[idx]
        };
        return JSON.stringify(payloadObj);
      });

      const resStr = await invoke<string>("batch_export_native", {
        casesPayloads,
        mergedFilePath: undefined
      });

      const parsedRes = JSON.parse(resStr);
      if (parsedRes.error) {
        throw new Error(parsedRes.error.message || "حدث خطأ أثناء تصدير الملفات للمجلد");
      }

      onProgress({
        currentIndex: totalCount,
        totalCount,
        currentCaseName: "اكتمل التصدير",
        statusText: `تم تصدير ${totalCount} ملف PDF في المجلد بنجاح!`,
        percent: 100
      });

      return {
        success: true,
        outputPath: options.outputDirectory,
        generatedCount: totalCount
      };
    }

    // Fallback: Individual files mode (sequential)
    const fallbackPaths = options.outputDirectory ? buildBatchPdfPaths(items, options.outputDirectory) : [];
    for (let i = 0; i < totalCount; i++) {
      const item = items[i];
      const percent = Math.round(((i) / totalCount) * 100);

      onProgress({
        currentIndex: i + 1,
        totalCount,
        currentCaseName: item.headName,
        statusText: `جارٍ تجهيز حالة (${i + 1} من ${totalCount}): ${item.headName}...`,
        percent
      });

      const targetSinglePath = fallbackPaths[i] || "";

      const payloadObj: any = {
        data: item.data,
        layout: layout || undefined,
        output_path: targetSinglePath || undefined
      };

      const resultStr = await invoke<string>("generate_pdf_engine", {
        payload: JSON.stringify(payloadObj)
      });

      const parsedRes = JSON.parse(resultStr);
      const filePath = parsedRes.file_path || parsedRes.output_path || parsedRes.result?.file_path;
      if (filePath) {
        tempPdfs.push(filePath);
      }
    }

    onProgress({
      currentIndex: totalCount,
      totalCount,
      currentCaseName: "اكتمال",
      statusText: `تم تصدير ${totalCount} ملف PDF بنجاح!`,
      percent: 100
    });

    return {
      success: true,
      outputPath: options.outputDirectory || tempPdfs[0],
      generatedCount: totalCount
    };
  } catch (err: any) {
    console.error("Batch export error:", err);
    return {
      success: false,
      error: `حدث خطأ أثناء التصدير المجمّع: ${err?.message || err}`,
      generatedCount: 0
    };
  }
}
