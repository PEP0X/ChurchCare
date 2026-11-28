import React, { useState, useEffect } from "react";
import {
  Loader2,
  CheckCircle2,
  FileDown,
  ExternalLink,
  X,
  FileCheck2,
  Sparkles,
  Layers,
  Image as ImageIcon
} from "lucide-react";

interface ExportProgressModalProps {
  isOpen: boolean;
  isGenerating: boolean;
  isSuccess: boolean;
  caseName?: string;
  outputPath?: string;
  errorMessage?: string | null;
  elapsedMs?: number;
  fileSizeBytes?: number;
  onClose: () => void;
}

export const ExportProgressModal: React.FC<ExportProgressModalProps> = ({
  isOpen,
  isGenerating,
  isSuccess,
  caseName,
  outputPath,
  errorMessage,
  elapsedMs,
  fileSizeBytes,
  onClose
}) => {
  const [currentStep, setCurrentStep] = useState<number>(0);

  // Animate stages dynamically during export
  useEffect(() => {
    if (isGenerating) {
      setCurrentStep(0);
      const t1 = setTimeout(() => setCurrentStep(1), 200);
      const t2 = setTimeout(() => setCurrentStep(2), 500);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
      };
    } else if (isSuccess) {
      setCurrentStep(3);
    }
  }, [isGenerating, isSuccess]);

  if (!isOpen) return null;

  const fileName = outputPath ? outputPath.split(/[\/\\]/).pop() || outputPath : "استمارة_البحث.pdf";
  const sizeFormatted = fileSizeBytes
    ? fileSizeBytes > 1024 * 1024
      ? `${(fileSizeBytes / (1024 * 1024)).toFixed(2)} ميجابايت`
      : `${Math.round(fileSizeBytes / 1024)} كيلوبايت`
    : null;

  const handleOpenFile = async () => {
    if (!outputPath) return;
    try {
      const isTauri =
        typeof window !== "undefined" &&
        ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
      if (isTauri) {
        const { Command } = await import("@tauri-apps/plugin-shell");
        // Windows 'explorer', Mac 'open'
        const isMac = navigator.userAgent.toLowerCase().includes("mac");
        const openCmd = isMac ? "open" : "explorer";
        await Command.create(openCmd, [outputPath]).execute();
      }
    } catch (e) {
      console.warn("Could not open file natively:", e);
    }
  };

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div className="relative w-full max-w-md bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl p-6 font-['IBM_Plex_Sans_Arabic'] text-white space-y-5 animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400">
              <FileDown className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span>{isSuccess ? "اكتمل تصدير الملف بنجاح" : "جارٍ تصدير استمارة البحث"}</span>
                {isSuccess && (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                    300 DPI جاهز
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-400">
                {caseName ? `حالة: ${caseName}` : "المحرك الأصلي فائق السرعة"}
              </p>
            </div>
          </div>
          {!isGenerating && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Content Body */}
        {isGenerating ? (
          <div className="py-4 space-y-5 text-center">
            {/* Animated Spinner with Glow */}
            <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full border-4 border-amber-500/20 animate-ping opacity-25" />
              <div className="absolute inset-0 rounded-full border-4 border-t-amber-400 border-r-transparent border-b-amber-500/30 border-l-transparent animate-spin" />
              <Sparkles className="w-6 h-6 text-amber-400 animate-pulse" />
            </div>

            <div className="space-y-1">
              <h4 className="text-sm font-bold text-slate-100">
                جارٍ التوليد عبر المحرك الأصلي فائق السرعة...
              </h4>
              <p className="text-xs text-slate-400">
                يتم ضبط الإحداثيات وتشكيل النصوص العربية وتضمين البطاقات في الذاكرة
              </p>
            </div>

            {/* Stages Timeline */}
            <div className="space-y-2 text-right bg-slate-950/60 border border-slate-800/80 rounded-xl p-3 text-xs">
              <div className="flex items-center gap-2 text-slate-300">
                <Layers className={`w-3.5 h-3.5 ${currentStep >= 0 ? "text-amber-400" : "text-slate-600"}`} />
                <span className={currentStep >= 0 ? "text-white font-medium" : "text-slate-500"}>
                  فحص وتدقيق وتخطيط بيانات الاستمارة
                </span>
                {currentStep >= 0 && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 mr-auto" />}
              </div>

              <div className="flex items-center gap-2 text-slate-300">
                <FileCheck2 className={`w-3.5 h-3.5 ${currentStep >= 1 ? "text-amber-400" : "text-slate-600"}`} />
                <span className={currentStep >= 1 ? "text-white font-medium" : "text-slate-500"}>
                  تشكيل الخط العربي HarfBuzz وتضمين TrueType
                </span>
                {currentStep >= 1 && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 mr-auto" />}
              </div>

              <div className="flex items-center gap-2 text-slate-300">
                <ImageIcon className={`w-3.5 h-3.5 ${currentStep >= 2 ? "text-amber-400" : "text-slate-600"}`} />
                <span className={currentStep >= 2 ? "text-white font-medium" : "text-slate-500"}>
                  معالجة الصور والبطاقات وضغط الـ PDF للطباعة
                </span>
                {currentStep >= 2 ? (
                  <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin mr-auto" />
                ) : null}
              </div>
            </div>
          </div>
        ) : isSuccess ? (
          <div className="py-2 space-y-4">
            {/* Success Emblem */}
            <div className="flex items-center gap-3 p-3.5 rounded-xl bg-emerald-950/30 border border-emerald-500/40 text-emerald-300">
              <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
              <div className="text-xs">
                <div className="font-bold text-white text-sm">تم استخراج ملف الـ PDF بنجاح</div>
                <div className="text-emerald-400/90 mt-0.5">
                  جاهز للطباعة المباشرة على الوجهين أو الإرسال بدقة طباعة فائقة 300 DPI
                </div>
              </div>
            </div>

            {/* File Details Card */}
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-800/80">
                <span className="text-slate-400">اسم الملف:</span>
                <span className="font-mono font-bold text-amber-300 truncate max-w-[200px]" title={fileName}>
                  {fileName}
                </span>
              </div>

              {sizeFormatted && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">حجم الملف:</span>
                  <span className="text-slate-200 font-mono">{sizeFormatted}</span>
                </div>
              )}

              {elapsedMs !== undefined && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">زمن المعالجة:</span>
                  <span className="text-emerald-400 font-mono font-semibold">{elapsedMs} مللي ثانية ⚡</span>
                </div>
              )}

              {outputPath && (
                <div className="pt-1 text-[11px] text-slate-500 truncate" title={outputPath}>
                  <span className="text-slate-400">المسار: </span>
                  {outputPath}
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={handleOpenFile}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-slate-950 font-bold text-xs shadow-md shadow-amber-500/20 active:scale-95 transition-all cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>فتح الملف الآن</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="py-2 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white font-medium text-xs border border-slate-700 active:scale-95 transition-all cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        ) : errorMessage ? (
          <div className="py-3 space-y-3">
            <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-300 text-xs space-y-1">
              <div className="font-bold text-white">تعذر تصدير الملف</div>
              <div>{errorMessage}</div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-medium text-xs transition-colors"
            >
              إغلاق
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
};
