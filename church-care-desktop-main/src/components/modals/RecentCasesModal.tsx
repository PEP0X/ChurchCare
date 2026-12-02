import React, { useState, useEffect, useMemo } from "react";
import {
  FolderOpen,
  Search,
  Pin,
  Trash2,
  X,
  FileText,
  Clock,
  Users,
  CreditCard,
  Building,
  CheckCircle2,
  Printer,
  ChevronLeft,
  ShieldCheck,
  Download,
  Upload
} from "lucide-react";
import {
  RecentCaseRecord,
  VaultStats,
  getRecentCases,
  deleteCaseFromLibrary,
  togglePinCase,
  searchRecentCases,
  getVaultStats,
  isTauriVaultAvailable,
  exportEncryptedVaultBackup,
  importEncryptedVaultBackup
} from "../../services/caseLibraryService";
import { ConfirmDialog } from "../ConfirmDialog";

interface RecentCasesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectCase: (data: any, filePath?: string | null) => void;
  onOpenBatchWithCases?: (cases: RecentCaseRecord[]) => void;
  currentCaseId?: string | null;
}

export const RecentCasesModal: React.FC<RecentCasesModalProps> = ({
  isOpen,
  onClose,
  onSelectCase,
  onOpenBatchWithCases,
  currentCaseId
}) => {
  const [cases, setCases] = useState<RecentCaseRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [vaultStats, setVaultStats] = useState<VaultStats | null>(null);
  const [vaultNotice, setVaultNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Load cases from Encrypted SQLite Vault (or IndexedDB fallback) on modal open
  useEffect(() => {
    if (isOpen) {
      loadCases();
      setSelectedIds(new Set());
      setSearchQuery("");
      setVaultNotice(null);
    }
  }, [isOpen]);

  const loadCases = async (queryStr?: string) => {
    setIsLoading(true);
    const [list, stats] = await Promise.all([getRecentCases(queryStr), getVaultStats()]);
    setCases(list);
    setVaultStats(stats);
    setIsLoading(false);
  };

  // Live Rust FTS5 search across the full encrypted SQLite vault when typing in Tauri
  useEffect(() => {
    if (!isOpen || !isTauriVaultAvailable()) return;
    const timer = setTimeout(() => {
      getRecentCases(searchQuery).then((list) => setCases(list));
    }, 120);
    return () => clearTimeout(timer);
  }, [searchQuery, isOpen]);

  const handleExportEncryptedVault = async () => {
    try {
      setVaultNotice(null);
      const { save } = await import("@tauri-apps/plugin-dialog");
      const dateStr = new Date().toISOString().slice(0, 10);
      const destPath = await save({
        defaultPath: `churchcare_backup_${dateStr}.carevault`,
        filters: [{ name: "ChurchCare Encrypted Vault", extensions: ["carevault"] }]
      });
      if (!destPath || typeof destPath !== "string") return;
      const count = await exportEncryptedVaultBackup(destPath);
      setVaultNotice({
        type: "success",
        text: `تم تصدير نسخة احتياطية مشفّرة (AES-256) تحتوي على ${count} حالة بنجاح.`
      });
    } catch (err: any) {
      setVaultNotice({
        type: "error",
        text: err?.message || String(err) || "فشل تصدير النسخة الاحتياطية المشفّرة"
      });
    }
  };

  const handleImportEncryptedVault = async () => {
    try {
      setVaultNotice(null);
      const { open } = await import("@tauri-apps/plugin-dialog");
      const srcPath = await open({
        multiple: false,
        filters: [{ name: "ChurchCare Encrypted Vault", extensions: ["carevault"] }]
      });
      if (!srcPath || typeof srcPath !== "string") return;
      const count = await importEncryptedVaultBackup(srcPath);
      await loadCases();
      setVaultNotice({
        type: "success",
        text: `تمت استعادة ودمج ${count} حالة من النسخة الاحتياطية المشفّرة بنجاح.`
      });
    } catch (err: any) {
      setVaultNotice({
        type: "error",
        text: err?.message || String(err) || "فشل استيراد النسخة الاحتياطية المشفّرة"
      });
    }
  };

  const filteredCases = useMemo(() => {
    return searchRecentCases(cases, searchQuery);
  }, [cases, searchQuery]);

  const pinnedCount = useMemo(() => {
    return cases.filter((c) => c.isPinned).length;
  }, [cases]);

  const handleTogglePin = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    await togglePinCase(id);
    await loadCases();
  };

  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  const handleDelete = (e: React.MouseEvent, id: string, name: string) => {
    e.stopPropagation();
    setPendingDelete({ id, name });
  };

  const confirmDelete = async (confirmed: boolean) => {
    const target = pendingDelete;
    setPendingDelete(null);
    if (confirmed && target) {
      const { id } = target;
      await deleteCaseFromLibrary(id);
      setCases((prev) => prev.filter((c) => c.id !== id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const toggleSelectCase = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedIds.size === filteredCases.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredCases.map((c) => c.id)));
    }
  };

  const handleLaunchBatchWithSelected = () => {
    const selectedCases = cases.filter((c) => selectedIds.has(c.id));
    if (onOpenBatchWithCases && selectedCases.length > 0) {
      onClose();
      onOpenBatchWithCases(selectedCases);
    }
  };

  const formatRelativeTime = (timestamp: number) => {
    const diffMs = Date.now() - timestamp;
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    if (diffMin < 1) return "الآن";
    if (diffMin < 60) return `منذ ${diffMin} دقيقة`;
    if (diffHour < 24) return `منذ ${diffHour} ساعة`;
    if (diffDay === 1) return "أمس";
    if (diffDay < 7) return `منذ ${diffDay} أيام`;
    return new Date(timestamp).toLocaleDateString("ar-EG");
  };

  if (!isOpen) return null;

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-4xl max-h-[88vh] flex flex-col bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden font-['IBM_Plex_Sans_Arabic'] text-white"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/40">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
              <FolderOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>مدير الحالات السريع ومكتبة الملفات</span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300">
                  {cases.length} حالة
                </span>
                {pinnedCount > 0 && (
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300">
                    {pinnedCount} مثبتة 📌
                  </span>
                )}
                {vaultStats?.encrypted && (
                  <span
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 flex items-center gap-1"
                    title={`قاعدة بيانات SQLite مشفّرة (AES-256-GCM) • ${vaultStats.indexedNationalIds} رقم قومي مفهرس`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>SQLite مشفّر ({vaultStats.indexedNationalIds} رقم قومي)</span>
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                افتح وعدّل أي حالة سابقة مباشرة بالاسم أو الرقم القومي دون الحاجة للبحث في مجلدات الجهاز
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="إغلاق (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search & Actions Bar */}
        <div className="px-6 py-3 border-b border-slate-800 bg-slate-900/90 flex flex-wrap items-center justify-between gap-3">
          {/* Search Box */}
          <div className="relative flex-1 min-w-[280px]">
            <Search className="w-4 h-4 absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث بالاسم، الرقم القومي، كود الرعاية، أو اسم الكنيسة..."
              className="w-full pl-8 pr-10 py-2 rounded-xl bg-slate-950/60 border border-slate-700 focus:border-amber-500 focus:outline-none text-sm text-white placeholder-slate-500 transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs"
              >
                مسح
              </button>
            )}
          </div>

          {/* Batch CTA button if items are selected */}
          {selectedIds.size > 0 && onOpenBatchWithCases && (
            <button
              type="button"
              onClick={handleLaunchBatchWithSelected}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md shadow-amber-500/20 active:scale-95 transition-all"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة وتصدير مجمّع ({selectedIds.size})</span>
            </button>
          )}

          {filteredCases.length > 0 && (
            <button
              type="button"
              onClick={handleSelectAll}
              className="text-xs text-slate-400 hover:text-amber-400 transition-colors"
            >
              {selectedIds.size === filteredCases.length ? "إلغاء تحديد الكل" : "تحديد الكل"}
            </button>
          )}

          {isTauriVaultAvailable() && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportEncryptedVault}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-emerald-300 font-medium transition-colors"
                title="تصدير نسخة احتياطية مشفّرة (.carevault) لجميع الحالات"
              >
                <Download className="w-3.5 h-3.5" />
                <span>نسخة مشفّرة</span>
              </button>
              <button
                type="button"
                onClick={handleImportEncryptedVault}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-sky-300 font-medium transition-colors"
                title="استعادة ودمج الحالات من ملف نسخة احتياطية مشفّرة (.carevault)"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>استعادة</span>
              </button>
            </div>
          )}
        </div>

        {vaultNotice && (
          <div
            className={`mx-6 mt-3 px-3.5 py-2 rounded-xl text-xs font-medium border flex items-center justify-between ${
              vaultNotice.type === "success"
                ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-200"
                : "bg-rose-500/15 border-rose-500/35 text-rose-200"
            }`}
          >
            <span>{vaultNotice.text}</span>
            <button
              type="button"
              onClick={() => setVaultNotice(null)}
              className="text-slate-300 hover:text-white mr-2"
            >
              ✕
            </button>
          </div>
        )}

        {/* Content / Cases List */}
        <div className="flex-1 overflow-y-auto p-6 space-y-2.5 max-h-[58vh] scrollbar-thin scrollbar-thumb-slate-700">
          {isLoading ? (
            <div className="py-16 text-center text-slate-400">
              <div className="w-8 h-8 border-2 border-amber-400 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-sm">جارٍ تحميل مكتبة الحالات الأخيرة...</p>
            </div>
          ) : filteredCases.length === 0 ? (
            <div className="py-14 text-center">
              <FileText className="w-12 h-12 text-slate-600 mx-auto mb-3" />
              <p className="text-sm font-semibold text-slate-300">
                {searchQuery ? "لم يتم العثور على أي حالة مطابقة لكلمات البحث" : "لا توجد حالات محفوظة في المكتبة بعد"}
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                {searchQuery
                  ? "جرّب البحث باسم آخر، أو اكتب جزءاً من الرقم القومي أو كود الحالة."
                  : "بمجرد فتح، تعديل، أو حفظ أي ملف دراسة حالة (.care) سيتم أرشفته هنا تلقائياً لسرعة الوصول إليه لاحقاً."}
              </p>
            </div>
          ) : (
            filteredCases.map((rec) => {
              const isSelected = selectedIds.has(rec.id);
              const isCurrent = currentCaseId === rec.id || currentCaseId === rec.filePath;

              return (
                <div
                  key={rec.id}
                  onClick={() => {
                    onSelectCase(rec.data, rec.filePath);
                    onClose();
                  }}
                  className={`group relative flex items-center justify-between p-3.5 rounded-xl border transition-all cursor-pointer ${
                    rec.isPinned
                      ? "bg-amber-950/15 border-amber-500/40 hover:border-amber-500/70"
                      : isCurrent
                      ? "bg-emerald-950/20 border-emerald-500/50 hover:border-emerald-500/80"
                      : "bg-slate-950/40 border-slate-800 hover:border-slate-700 hover:bg-slate-800/40"
                  }`}
                >
                  <div className="flex items-center gap-3.5 flex-1 min-w-0">
                    {/* Multi-select Checkbox */}
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleSelectCase(rec.id)}
                      className="w-4 h-4 rounded border-slate-700 bg-slate-800 text-amber-500 focus:ring-amber-500 cursor-pointer"
                    />

                    {/* Pin button */}
                    <button
                      type="button"
                      onClick={(e) => handleTogglePin(e, rec.id)}
                      className={`p-1.5 rounded-lg transition-colors ${
                        rec.isPinned
                          ? "text-amber-400 bg-amber-500/10 hover:bg-amber-500/20"
                          : "text-slate-600 hover:text-amber-400 hover:bg-slate-800"
                      }`}
                      title={rec.isPinned ? "إلغاء التثبيت" : "تثبيت الحالة في الأعلى"}
                    >
                      <Pin className={`w-3.5 h-3.5 ${rec.isPinned ? "fill-amber-400" : ""}`} />
                    </button>

                    {/* Case details */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-white truncate group-hover:text-amber-300 transition-colors">
                          {rec.headName}
                        </span>
                        {rec.spouseName && (
                          <span className="text-xs text-slate-400 truncate hidden sm:inline">
                            • (الزوج/الزوجة: {rec.spouseName})
                          </span>
                        )}
                        {isCurrent && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                            الحالة المفتوحة حالياً
                          </span>
                        )}
                      </div>

                      {/* Badges / Metadata */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-[11px] text-slate-400">
                        {rec.nationalId && (
                          <span className="flex items-center gap-1 font-mono">
                            <CreditCard className="w-3 h-3 text-slate-500" />
                            <span>{rec.nationalId}</span>
                          </span>
                        )}

                        {rec.churchStudyId && (
                          <span className="px-1.5 py-0.2 rounded bg-slate-800 border border-slate-700/60 font-mono text-slate-300">
                            كود: {rec.churchStudyId}
                          </span>
                        )}

                        {rec.cathedralCareId && (
                          <span className="px-1.5 py-0.2 rounded bg-sky-950/60 border border-sky-800/40 text-sky-300 font-mono">
                            رعاية: {rec.cathedralCareId}
                          </span>
                        )}

                        {rec.churchName && (
                          <span className="flex items-center gap-1 truncate max-w-[180px]">
                            <Building className="w-3 h-3 text-slate-500" />
                            <span>{rec.churchName}</span>
                          </span>
                        )}

                        <span className="flex items-center gap-1">
                          <Users className="w-3 h-3 text-slate-500" />
                          <span>{rec.memberCount} أفراد</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Actions / Right Side */}
                  <div className="flex items-center gap-3 pl-2">
                    <span className="text-[10px] text-slate-500 flex items-center gap-1 whitespace-nowrap hidden sm:flex">
                      <Clock className="w-3 h-3" />
                      <span>{formatRelativeTime(rec.lastModified)}</span>
                    </span>

                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, rec.id, rec.headName)}
                      className="p-1.5 text-slate-500 hover:text-rose-400 hover:bg-rose-950/30 rounded-lg transition-colors"
                      title="إزالة الحالة من القائمة الأخيرة"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>

                    <div className="flex items-center gap-1 text-xs font-bold text-amber-400 group-hover:translate-x-0.5 transition-transform">
                      <span>فتح</span>
                      <ChevronLeft className="w-4 h-4" />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-slate-800 bg-slate-950/40 flex items-center justify-between text-xs text-slate-400">
          <span>يتم حفظ وتحديث الحالات تلقائياً عند فتح أو حفظ أي ملف</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium transition-colors"
          >
            إغلاق
          </button>
        </div>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          title={`حذف حالة "${pendingDelete.name}" من سجل الحالات؟`}
          message="سيتم حذفها من قائمة الحالات الأخيرة فقط، ولن يُحذف ملف الحالة الأصلي المحفوظ على جهازك."
          confirmLabel="حذف من السجل"
          tone="danger"
          onResult={confirmDelete}
        />
      )}
    </div>
  );
};
