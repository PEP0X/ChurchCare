import React, { useState } from "react";
import {
  Printer,
  Files,
  FolderOpen,
  Trash2,
  X,
  CheckCircle2,
  AlertCircle,
  FileText,
  Loader2,
  ExternalLink,
  Plus
} from "lucide-react";
import {
  BatchCaseItem,
  BatchExportOptions,
  BatchExportProgress,
  executeBatchExport,
  parseCaseFileContent,
  recentRecordToBatchItem,
  mergeBatchItems
} from "../../services/batchExportService";
import { RecentCaseRecord } from "../../services/caseLibraryService";

interface BatchExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialCases?: RecentCaseRecord[];
  onToast: (msg: string, type?: "success" | "error" | "info") => void;
}

export const BatchExportModal: React.FC<BatchExportModalProps> = ({
  isOpen,
  onClose,
  initialCases,
  onToast
}) => {
  const [items, setItems] = useState<BatchCaseItem[]>(() => {
    if (initialCases && initialCases.length > 0) {
      return initialCases.map(recentRecordToBatchItem);
    }
    return [];
  });

  const [mergeIntoSingle, setMergeIntoSingle] = useState<boolean>(true);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [progress, setProgress] = useState<BatchExportProgress | null>(null);
  const [resultPath, setResultPath] = useState<string | null>(null);

  // Sync initial cases if provided
  React.useEffect(() => {
    if (initialCases && initialCases.length > 0) {
      setItems(initialCases.map(recentRecordToBatchItem));
    }
  }, [initialCases]);

  // Pick individual .care / .json files
  const handlePickFiles = async () => {
    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    if (isTauri) {
      try {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const { invoke } = await import("@tauri-apps/api/core");

        const selected = await open({
          multiple: true,
          filters: [
            { name: "ملفات دراسة الحالة (*.care, *.json)", extensions: ["care", "json"] }
          ]
        });

        if (!selected) return;
        const filePaths = Array.isArray(selected) ? selected : [selected];
        const newItems: BatchCaseItem[] = [];

        for (const fp of filePaths) {
          try {
            const content = await invoke<string>("read_text_file", { path: fp });
            const parsed = parseCaseFileContent(content, fp);
            if (parsed) {
              newItems.push(parsed);
            }
          } catch (err) {
            console.warn("Could not read file:", fp, err);
          }
        }

        if (newItems.length > 0) {
          const { items: merged, added } = mergeBatchItems(items, newItems);
          setItems(merged);
          onToast(
            added > 0
              ? `تمت إضافة ${added} حالة إلى قائمة التصدير المجمّع`
              : "الحالات المختارة موجودة بالفعل في القائمة",
            added > 0 ? "success" : "info"
          );
        }
      } catch (err: any) {
        onToast(`فشل قراءة الملفات: ${err?.message || err}`, "error");
      }
      return;
    }

    // Web Fallback
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".care,.json";
    input.onchange = async (e: any) => {
      const files: FileList = e.target.files;
      if (!files) return;
      const newItems: BatchCaseItem[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const text = await file.text();
        const parsed = parseCaseFileContent(text, undefined, file.name);
        if (parsed) newItems.push(parsed);
      }
      if (newItems.length > 0) {
        setItems((prev) => [...prev, ...newItems]);
        onToast(`تمت إضافة ${newItems.length} حالة`, "success");
      }
    };
    input.click();
  };

  // Pick entire folder of .care files (Tauri)
  const handlePickFolder = async () => {
    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    if (!isTauri) {
      onToast("اختيار مجلد متاح فقط في تطبيق سطح المكتب", "info");
      return;
    }

    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const { invoke } = await import("@tauri-apps/api/core");

      const folderPath = await open({
        directory: true,
        multiple: false
      });

      if (!folderPath || typeof folderPath !== "string") return;

      const scannedPaths = await invoke<string[]>("scan_care_files_in_dir", {
        dirPath: folderPath
      });

      if (scannedPaths.length === 0) {
        onToast("لم يتم العثور على أي ملفات .care أو .json في هذا المجلد", "info");
        return;
      }

      const newItems: BatchCaseItem[] = [];
      for (const fp of scannedPaths) {
        try {
          const content = await invoke<string>("read_text_file", { path: fp });
          const parsed = parseCaseFileContent(content, fp);
          if (parsed) newItems.push(parsed);
        } catch {
          // ignore unreadable
        }
      }

      if (newItems.length > 0) {
        const { items: merged, added } = mergeBatchItems(items, newItems);
        setItems(merged);
        onToast(
          added > 0
            ? `تم مسح المجلد وإضافة ${added} حالة بنجاح!`
            : "كل حالات هذا المجلد موجودة بالفعل في القائمة",
          added > 0 ? "success" : "info"
        );
      }
    } catch (err: any) {
      onToast(`فشل مسح المجلد: ${err?.message || err}`, "error");
    }
  };

  const handleRemoveItem = (id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const handleClearAll = () => {
    setItems([]);
    setResultPath(null);
    setProgress(null);
  };

  // Run the batch generation
  const handleStartExport = async () => {
    if (items.length === 0) {
      onToast("يرجى إضافة حالات إلى قائمة التصدير أولاً", "info");
      return;
    }

    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    let destinationPath = "";
    let destinationDir = "";

    if (isTauri) {
      const { save, open } = await import("@tauri-apps/plugin-dialog");

      if (mergeIntoSingle) {
        const defaultName = `ملف_حالات_الرعاية_المجمع_${items.length}_حالة.pdf`;
        const chosen = await save({
          defaultPath: defaultName,
          filters: [{ name: "ملف PDF مجمّع (*.pdf)", extensions: ["pdf"] }]
        });
        if (!chosen) return;
        destinationPath = chosen.toLowerCase().endsWith(".pdf") ? chosen : `${chosen}.pdf`;
      } else {
        const chosenDir = await open({
          directory: true,
          multiple: false
        });
        if (!chosenDir || typeof chosenDir !== "string") return;
        destinationDir = chosenDir;
      }
    }

    setIsExporting(true);
    setResultPath(null);

    const options: BatchExportOptions = {
      mergeIntoSinglePdf: mergeIntoSingle,
      mergedFilePath: destinationPath,
      outputDirectory: destinationDir
    };

    const result = await executeBatchExport(items, options, (p) => {
      setProgress(p);
    });

    setIsExporting(false);

    if (result.success && result.outputPath) {
      setResultPath(result.outputPath);
      onToast(
        mergeIntoSingle
          ? `تم إنشاء ودمج ملف الـ PDF لـ ${result.generatedCount} حالة بنجاح!`
          : `تم تصدير ${result.generatedCount} ملف PDF بنجاح في المجلد المحدد!`,
        "success"
      );
    } else {
      onToast(result.error || "فشل التصدير المجمّع", "error");
    }
  };

  const handleOpenResultFile = async () => {
    if (!resultPath) return;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      // Try to open using native system viewer
      await invoke("tauri", {
        __tauriModule: "Shell",
        message: { cmd: "open", path: resultPath }
      }).catch(async () => {
        const { open } = await import("@tauri-apps/plugin-shell");
        await open(resultPath);
      });
    } catch (err: any) {
      onToast(`الملف محفوظ في: ${resultPath}`, "info");
    }
  };

  if (!isOpen) return null;

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-3xl max-h-[90vh] flex flex-col bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden font-['IBM_Plex_Sans_Arabic'] text-white"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/40">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
              <Printer className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>الطباعة والتصدير المجمّع (Batch Export & Merge)</span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300">
                  {items.length} حالة في القائمة
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                تصدير وطباعة 20 أو 30 استمارة معاً في ملف PDF واحد مجمّع جاهز للطباعة على الوجهين لاجتماع اللجنة
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isExporting}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Toolbar: Add Files / Folder */}
        <div className="px-6 py-3 border-b border-slate-800 bg-slate-900/90 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isExporting}
              onClick={handlePickFiles}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-medium border border-slate-700 transition-colors disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5 text-amber-400" />
              <span>إضافة ملفات .care متعددة</span>
            </button>

            <button
              type="button"
              disabled={isExporting}
              onClick={handlePickFolder}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white text-xs font-medium border border-slate-700 transition-colors disabled:opacity-50"
            >
              <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
              <span>مسح مجلد كامل</span>
            </button>
          </div>

          {items.length > 0 && !isExporting && (
            <button
              type="button"
              onClick={handleClearAll}
              className="text-xs text-rose-400 hover:text-rose-300 transition-colors"
            >
              تفريغ القائمة
            </button>
          )}
        </div>

        {/* Export Mode Selection */}
        <div className="px-6 py-3 bg-slate-950/20 border-b border-slate-800/80 flex items-center justify-between text-xs">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={isExporting}
              checked={mergeIntoSingle}
              onChange={(e) => setMergeIntoSingle(e.target.checked)}
              className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-amber-500 focus:ring-amber-500 cursor-pointer"
            />
            <span className="font-semibold text-slate-200">
              دمج كافة الحالات في ملف PDF واحد مجمّع (جاهز لطباعة الوجهين لاجتماع اللجنة)
            </span>
          </label>
        </div>

        {/* Queue List */}
        <div className="flex-1 overflow-y-auto p-6 space-y-2 max-h-[46vh] scrollbar-thin scrollbar-thumb-slate-700">
          {items.length === 0 ? (
            <div className="py-12 text-center text-slate-500">
              <Files className="w-12 h-12 mx-auto mb-2 text-slate-600" />
              <p className="text-sm font-semibold text-slate-300">قائمة التصدير فارغة</p>
              <p className="text-xs mt-1 text-slate-500">
                انقر على «إضافة ملفات» أو «مسح مجلد» لإدراج ملفات الحالات المراد طباعتها دفعة واحدة.
              </p>
            </div>
          ) : (
            items.map((item, idx) => (
              <div
                key={item.id}
                className="flex items-center justify-between p-3 rounded-xl bg-slate-950/40 border border-slate-800 hover:border-slate-700/80 text-xs transition-colors"
              >
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <span className="w-6 text-center font-mono font-bold text-slate-500 text-xs">
                    {idx + 1}
                  </span>
                  <FileText className="w-4 h-4 text-amber-400 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-white truncate text-sm">
                        {item.headName}
                      </span>
                      {item.churchStudyId && (
                        <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                          كود: {item.churchStudyId}
                        </span>
                      )}
                      {item.nationalId && (
                        <span className="text-[10px] font-mono text-slate-400 hidden sm:inline">
                          🆔 {item.nationalId}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-400 truncate block mt-0.5">
                      {item.fileName}
                    </span>
                  </div>
                </div>

                {!isExporting && (
                  <button
                    type="button"
                    onClick={() => handleRemoveItem(item.id)}
                    className="p-1.5 text-slate-500 hover:text-rose-400 rounded-lg hover:bg-rose-950/20 transition-colors mr-2"
                    title="حذف من القائمة"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Progress Bar & Status (when exporting) */}
        {isExporting && progress && (
          <div className="px-6 py-3 bg-amber-500/10 border-t border-amber-500/20 space-y-2 animate-in fade-in">
            <div className="flex items-center justify-between text-xs font-bold text-amber-300">
              <span className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                <span>{progress.statusText}</span>
              </span>
              <span>{progress.percent}%</span>
            </div>
            <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
              <div
                className="bg-amber-400 h-full rounded-full transition-all duration-200"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Result Link */}
        {resultPath && (
          <div className="px-6 py-3 bg-emerald-950/40 border-t border-emerald-500/30 flex items-center justify-between text-xs text-emerald-300">
            <div className="flex items-center gap-2 truncate">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">تم التصدير بنجاح: {resultPath}</span>
            </div>
            <button
              type="button"
              onClick={handleOpenResultFile}
              className="flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 font-bold text-xs shrink-0 transition-colors"
            >
              <span>فتح الملف</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/40 flex items-center justify-between">
          <span className="text-xs text-slate-400">
            {items.length > 0 ? `سيتم معالجة ${items.length} حالة بدقة 300 DPI عبر محرك Rust الأصلي` : ""}
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isExporting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium transition-colors disabled:opacity-50"
            >
              إلغاء
            </button>

            <button
              type="button"
              disabled={isExporting || items.length === 0}
              onClick={handleStartExport}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black shadow-lg shadow-amber-500/20 active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>جارٍ التصدير...</span>
                </>
              ) : (
                <>
                  <Printer className="w-4 h-4" />
                  <span>بدء التصدير المجمّع ({items.length})</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
