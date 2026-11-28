import React from "react";
import { AlertTriangle, Clock, RefreshCw, X, ShieldAlert, FileText } from "lucide-react";
import { AutoRecoveryDraft } from "../../services/autoRecoveryService";

interface AutoRecoveryModalProps {
  isOpen: boolean;
  draft: AutoRecoveryDraft | null;
  onRestore: () => void;
  onDiscard: () => void;
}

export const AutoRecoveryModal: React.FC<AutoRecoveryModalProps> = ({
  isOpen,
  draft,
  onRestore,
  onDiscard
}) => {
  if (!isOpen || !draft) return null;

  const dateFormatted = new Date(draft.timestamp).toLocaleString("ar-EG", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div className="relative w-full max-w-lg bg-slate-900 border border-amber-500/50 rounded-2xl shadow-2xl p-6 font-['IBM_Plex_Sans_Arabic'] text-white space-y-5 animate-in zoom-in-95 duration-200">
        {/* Header Icon + Title */}
        <div className="flex items-start gap-4">
          <div className="p-3 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <span>استعادة مسودة جلسة غير محفوظة</span>
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40">
                حماية تلقائية
              </span>
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              تم اكتشاف مسودة محفوظة تلقائياً في الخلفية من جلسة سابقة حدث بها انقطاع مفاجئ أو إغلاق غير متوقع.
            </p>
          </div>
        </div>

        {/* Draft Summary Card */}
        <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2.5 text-xs">
          <div className="flex items-center justify-between pb-2 border-b border-slate-800/80">
            <span className="text-slate-400">رب الأسرة / اسم الحالة:</span>
            <span className="font-bold text-amber-300 text-sm">{draft.headName}</span>
          </div>

          {draft.churchStudyId && (
            <div className="flex items-center justify-between">
              <span className="text-slate-400">رقم استمارة البحث:</span>
              <span className="font-mono text-slate-200">{draft.churchStudyId}</span>
            </div>
          )}

          {draft.nationalId && (
            <div className="flex items-center justify-between">
              <span className="text-slate-400">الرقم القومي:</span>
              <span className="font-mono text-slate-200">{draft.nationalId}</span>
            </div>
          )}

          <div className="flex items-center justify-between text-slate-400 pt-1">
            <span className="flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              <span>توقيت الحفظ التلقائي:</span>
            </span>
            <span className="font-medium text-slate-300">{dateFormatted}</span>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onDiscard}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-medium transition-colors"
          >
            تجاهل المسودة والبدء من جديد
          </button>

          <button
            type="button"
            onClick={onRestore}
            className="flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 active:scale-95 transition-all"
          >
            <RefreshCw className="w-4 h-4" />
            <span>استعادة البيانات ومتابعة العمل</span>
          </button>
        </div>
      </div>
    </div>
  );
};
