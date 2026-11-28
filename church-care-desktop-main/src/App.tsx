import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { CaseStudyData, OtherResident } from "./types/schema";
import { DocumentLayout } from "./types/layout";
import { DEFAULT_DOCUMENT_LAYOUT } from "./config/defaultDocumentLayout";
import { InteractiveDocumentCanvas } from "./components/canvas/InteractiveDocumentCanvas";
import { TEMPLATE_IMAGES } from "./utils/templateImages";
import {
  countEmbeddedImages,
  getCleanInitialState,
  isMockTestData,
  sanitizeAndMergeCaseData,
  applyCaseUpdate,
  isSameCaseContent
} from "./utils/caseData";
import { getValueByPath, setValueByPath } from "./utils/fieldBindings";
import { loadActiveLayout, saveActiveLayout } from "./utils/layoutStorage";
import {
  createBirthCertsPage,
  createIdCardsPage,
  createLedgerPage,
  extraIndexToPageNumber,
  insertExtraPage
} from "./utils/extraPages";
import { ConfirmDialog, ConfirmOptions } from "./components/ConfirmDialog";
const VisualCoordinateStudio = React.lazy(() =>
  import("./components/studio/VisualCoordinateStudio").then((m) => ({ default: m.VisualCoordinateStudio }))
);
const ImageCropperModal = React.lazy(() =>
  import("./components/studio/ImageCropperModal").then((m) => ({ default: m.ImageCropperModal }))
);
import { invoke } from "@tauri-apps/api/core";
const ActivationModal = React.lazy(() =>
  import("./components/ActivationModal").then((m) => ({ default: m.ActivationModal }))
);
const AboutModal = React.lazy(() =>
  import("./components/AboutModal").then((m) => ({ default: m.AboutModal }))
);
const UpdateNotificationModal = React.lazy(() =>
  import("./components/UpdateNotificationModal").then((m) => ({ default: m.UpdateNotificationModal }))
);
const RecentCasesModal = React.lazy(() =>
  import("./components/modals/RecentCasesModal").then((m) => ({ default: m.RecentCasesModal }))
);
const BatchExportModal = React.lazy(() =>
  import("./components/modals/BatchExportModal").then((m) => ({ default: m.BatchExportModal }))
);
const AutoRecoveryModal = React.lazy(() =>
  import("./components/modals/AutoRecoveryModal").then((m) => ({ default: m.AutoRecoveryModal }))
);
const ExportProgressModal = React.lazy(() =>
  import("./components/modals/ExportProgressModal").then((m) => ({ default: m.ExportProgressModal }))
);
import { checkForAppUpdates, UpdateCheckResult } from "./services/updaterService";
import {
  saveCaseToLibrary,
  generateCaseRecordId,
  RecentCaseRecord
} from "./services/caseLibraryService";
import {
  saveEmergencyDraft,
  getEmergencyDraft,
  clearEmergencyDraft,
  isDraftWorthRecovering,
  AutoRecoveryDraft
} from "./services/autoRecoveryService";
import { useSidecar } from "./hooks/useSidecar";
import { parseEgyptianNationalId } from "./hooks/useNationalId";
import { recalculatePage4Totals, MIDDLE_TABLE_PROJECT_BINDINGS } from "./utils/page4Calculations";
import { saveSessionToIndexedDB, loadSessionFromIndexedDB, clearSessionFromIndexedDB } from "./utils/sessionStorage";
import {
  FileDown,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  ZoomIn,
  ZoomOut,
  HeartHandshake,
  CheckCircle2,
  RotateCcw,
  Sliders,
  AlertCircle,
  AlertTriangle,
  X,
  PanelRightClose,
  PanelRightOpen,
  FileBadge,
  Calendar,
  UserCheck,
  Users,
  Coins,
  Scale,
  FileSignature,
  Check,
  ShieldCheck,
  FolderOpen,
  FolderClock,
  Printer,
  Save,
  FileText,
  Info,
  Home,
  CreditCard,
  FileSpreadsheet,
  CopyPlus,
  Trash2
} from "lucide-react";
import {
  ExtraPage,
  ExtraIdCardsPage,
  ExtraBirthCertsPage,
  DuplicatedLedgerPage,
  HusbandStatus
} from "./types/schema";
import { isChurchNameLocked, getLockedChurchName } from "./utils/churchLicense";
import {
  getHeadOfHouseholdName,
  getCaseStudyFileName,
  getCaseStudyDisplayName,
  isHusbandAbsent,
  getHusbandStatusLabel,
  HUSBAND_STATUS_LABELS
} from "./utils/caseStudyUtils";

const HUSBAND_STATUS_OPTIONS: { id: HusbandStatus; label: string; icon: string; desc: string }[] = [
  { id: "present", label: "متواجد (عايش)", icon: "🟢", desc: "الزوج متواجد وهو عائل الأسرة الأساسي" },
  { id: "deceased", label: "متوفي", icon: "⚰️", desc: "الزوج متوفي والزوجة أصبحت أرملة ورب الأسرة" },
  { id: "abandoned", label: "تارك المنزل", icon: "🚪", desc: "الزوج ترك المنزل والأسرة والزوجة هي العائل" },
  { id: "apostate", label: "خارج الحظيرة", icon: "⚠️", desc: "ترك العقيدة والزوجة هي رب الأسرة" },
  { id: "separated", label: "منفصل / طلاق", icon: "⚖️", desc: "انفصال الزوجين والزوجة ترعى الأبناء" },
  { id: "traveler", label: "مسافر / غائب", icon: "✈️", desc: "الزوج مسافر أو مغترب والزوجة تدير المنزل" },
  { id: "prisoner", label: "سجين / محبوس", icon: "🔒", desc: "الزوج مقيد الحرية والزوجة رب الأسرة" },
  { id: "other", label: "أخرى...", icon: "✍️", desc: "حالة استثنائية أخرى يحددها الباحث" }
];



/**
 * Saves case data to browser/WebView localStorage safely without crashing if size exceeds quota.
 */
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
function clampZoom(value: number): number {
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)) * 100) / 100;
}

// Once a full copy has overflowed the localStorage quota, later saves go straight to the
// image-free copy instead of serializing several MB only to have the write rejected again.
// IndexedDB always keeps the complete case including images.
let localStorageQuotaExceeded = false;

function safeSaveToLocalStorage(caseData: CaseStudyData) {
  // Asynchronously preserve 100% of case data and high-res images in IndexedDB (No 5MB limit)
  saveSessionToIndexedDB(caseData).catch((err) => console.warn("IndexedDB save error:", err));

  try {
    if (localStorageQuotaExceeded) throw new Error("quota previously exceeded");
    localStorage.setItem("church_care_active_case_data", JSON.stringify(caseData));
  } catch (err) {
    if (!localStorageQuotaExceeded) {
      console.warn("localStorage quota exceeded, caching stripped metadata copy in localStorage:", err);
    }
    localStorageQuotaExceeded = true;
    try {
      const stripped: CaseStudyData = {
        ...caseData,
        husband_id_image: undefined,
        husband_id_back_image: undefined,
        wife_id_image: undefined,
        wife_id_back_image: undefined,
        extra_pages: caseData.extra_pages?.map((ep) => {
          if (ep.type === "id_cards") {
            return { ...ep, images: new Array(8).fill(undefined) };
          }
          if (ep.type === "birth_certs") {
            return { ...ep, images: [undefined, undefined] };
          }
          return ep;
        })
      };
      localStorage.setItem("church_care_active_case_data", JSON.stringify(stripped));
    } catch (innerErr) {
      console.warn("Unable to save even stripped state to localStorage:", innerErr);
    }
  }
}

export const App: React.FC = () => {
  // 🛡️ Hardware-Locked Licensing State
  const [isLicensed, setIsLicensed] = useState<boolean>(false);
  const [isVerifyingLicense, setIsVerifyingLicense] = useState<boolean>(true);
  const [isTransitioningToLock, setIsTransitioningToLock] = useState<boolean>(false);
  const [licensedClientName, setLicensedClientName] = useState<string>("");
  const [showActivationModal, setShowActivationModal] = useState<boolean>(false);
  const [showAboutModal, setShowAboutModal] = useState<boolean>(false);
  const [licenseReason, setLicenseReason] = useState<string | null>(null);
  const [activeUpdateInfo, setActiveUpdateInfo] = useState<UpdateCheckResult | null>(null);

  // 📂 Case Library, Batch Export, and Auto-Recovery States
  const [showRecentCasesModal, setShowRecentCasesModal] = useState<boolean>(false);
  const [showBatchExportModal, setShowBatchExportModal] = useState<boolean>(false);
  const [batchInitialCases, setBatchInitialCases] = useState<RecentCaseRecord[]>([]);
  const [recoveryDraft, setRecoveryDraft] = useState<AutoRecoveryDraft | null>(null);
  const [showRecoveryModal, setShowRecoveryModal] = useState<boolean>(false);

  // 🚀 PDF Export High-Performance Progress & Loading State
  const [exportModalState, setExportModalState] = useState<{
    isOpen: boolean;
    isGenerating: boolean;
    isSuccess: boolean;
    caseName?: string;
    outputPath?: string;
    errorMessage?: string | null;
    elapsedMs?: number;
    fileSizeBytes?: number;
  }>({
    isOpen: false,
    isGenerating: false,
    isSuccess: false
  });

  // Auto-check for updates on launch (silent background check)
  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const update = await checkForAppUpdates();
        if (update.available) {
          setActiveUpdateInfo(update);
        }
      } catch (err) {
        console.debug("Silent update check skipped:", err);
      }
    }, 4000);

    return () => clearTimeout(timer);
  }, []);

  // Church-Locked Licensing: if license client name starts with "كنيسة", lock church everywhere!
  const isChurchLocked = isLicensed && isChurchNameLocked(licensedClientName);
  const lockedChurchName = isChurchLocked ? getLockedChurchName(licensedClientName) : null;

  // References to prevent heartbeat re-entrance and focus race-conditions
  const isLicensedRef = useRef<boolean>(false);
  const isTransitioningRef = useRef<boolean>(false);
  const isCheckingHeartbeatRef = useRef<boolean>(false);

  useEffect(() => {
    isLicensedRef.current = isLicensed;
  }, [isLicensed]);

  useEffect(() => {
    isTransitioningRef.current = isTransitioningToLock;
  }, [isTransitioningToLock]);

  // Helper function to trigger a smooth cinematic transition into the activation screen
  const handleServerRevocation = (message?: string) => {
    // Prevent duplicate triggers if already un-licensed or already in transition
    if (!isLicensedRef.current || isTransitioningRef.current) return;
    isTransitioningRef.current = true;

    console.warn("🚨 License revoked or reset on server:", message);
    setLicenseReason(message || "تم فك ربط أو إلغاء الترخيص من قبل إدارة النظام.");
    setIsTransitioningToLock(true);

    // After 600ms of smooth blur & modal entrance, unmount workspace completely for zero DOM leakage
    setTimeout(() => {
      setIsLicensed(false);
      setIsTransitioningToLock(false);
      setShowActivationModal(true);
      isLicensedRef.current = false;
      isTransitioningRef.current = false;
    }, 600);
  };

  useEffect(() => {
    // Browser-only UI preview on the Vite dev server (no Tauri backend available).
    // `import.meta.env.DEV` is replaced with `false` in production builds, so this
    // branch is stripped from the shipped app; the Rust side still enforces the license.
    if (import.meta.env.DEV && typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
      setIsVerifyingLicense(false);
      setIsLicensed(true);
      isLicensedRef.current = true;
      setLicensedClientName("معاينة المتصفح (وضع التطوير)");
      return;
    }

    // 1. Instant local verification on startup (0ms, offline-safe)
    invoke<{ is_licensed: boolean; client_name: string | null; message: string }>("check_license_status")
      .then((status) => {
        setIsVerifyingLicense(false);
        setIsLicensed(status.is_licensed);
        isLicensedRef.current = status.is_licensed;

        if (status.is_licensed) {
          setLicensedClientName(status.client_name || "");
          setShowActivationModal(false);
          setLicenseReason(null);

          // Trigger asynchronous realtime validation once in background
          invoke<{ is_licensed: boolean; client_name: string | null; message: string }>("check_license_heartbeat")
            .then(async (heartbeatStatus) => {
              if (!heartbeatStatus.is_licensed && isLicensedRef.current) {
                try {
                  await new Promise((r) => setTimeout(r, 4000));
                  const recheck = await invoke<{ is_licensed: boolean; client_name: string | null; message: string }>("check_license_heartbeat");
                  if (!recheck.is_licensed && isLicensedRef.current) {
                    handleServerRevocation(recheck.message);
                  }
                } catch {
                  // Ignore transient network errors
                }
              }
            })
            .catch(() => { });
        } else {
          setLicenseReason(status.message);
          setShowActivationModal(true);
        }
      })
      .catch((err) => {
        setIsVerifyingLicense(false);
        console.error("License check error:", err);
        setIsLicensed(false);
        isLicensedRef.current = false;
        setLicenseReason("تعذر التحقق من ترخيص البرنامج.");
        setShowActivationModal(true);
      });

    // 2. Realtime Background Heartbeat (every 10 minutes - enterprise desktop standard)
    // Synchronizes with Cloud Firestore cleanly without disrupting the user
    const heartbeatInterval = setInterval(() => {
      if (!isLicensedRef.current || isTransitioningRef.current || isCheckingHeartbeatRef.current) {
        return;
      }
      isCheckingHeartbeatRef.current = true;

      invoke<{ is_licensed: boolean; client_name: string | null; message: string }>("check_license_heartbeat")
        .then(async (heartbeatStatus) => {
          if (!heartbeatStatus.is_licensed && isLicensedRef.current) {
            try {
              await new Promise((r) => setTimeout(r, 5000));
              const recheck = await invoke<{ is_licensed: boolean; client_name: string | null; message: string }>("check_license_heartbeat");
              if (!recheck.is_licensed && isLicensedRef.current) {
                handleServerRevocation(recheck.message);
              }
            } catch {
              // Ignore transient network errors
            }
          }
        })
        .catch((err) => {
          console.debug("Background heartbeat skipped:", err);
        })
        .finally(() => {
          isCheckingHeartbeatRef.current = false;
        });
    }, 10 * 60 * 1000);

    return () => {
      clearInterval(heartbeatInterval);
    };
  }, []);

  // Load saved active case from localStorage or start clean with getCleanInitialState()
  const [data, setData] = useState<CaseStudyData>(() => {
    try {
      const saved = localStorage.getItem("church_care_active_case_data");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (isMockTestData(parsed)) {
          console.info("Purging legacy sample/mock test data from localStorage");
          localStorage.removeItem("church_care_active_case_data");
          return getCleanInitialState();
        }
        return sanitizeAndMergeCaseData(parsed);
      }
    } catch (e) {
      console.error("Failed to load saved case data from localStorage:", e);
    }
    return getCleanInitialState();
  });

  // Keep church_name strictly synchronized to licensed church if license starts with "كنيسة"
  useEffect(() => {
    if (isChurchLocked && lockedChurchName) {
      setData((prev) => {
        if (prev.page1?.church_name !== lockedChurchName) {
          return {
            ...prev,
            page1: {
              ...prev.page1,
              church_name: lockedChurchName
            }
          };
        }
        return prev;
      });
    }
  }, [isChurchLocked, lockedChurchName]);

  const [activePage, setActivePage] = useState<number>(1);
  const [scale, setScaleState] = useState<number>(() => {
    try {
      const saved = parseFloat(localStorage.getItem("church_care_zoom") || "");
      if (Number.isFinite(saved)) return clampZoom(saved);
    } catch {}
    return 1.0;
  });
  const setScale = (next: number | ((prev: number) => number)) => {
    setScaleState((prev) => {
      const value = clampZoom(typeof next === "function" ? next(prev) : next);
      try {
        localStorage.setItem("church_care_zoom", String(value));
      } catch {}
      return value;
    });
  };
  const mainScrollRef = useRef<HTMLElement | null>(null);
  // Tracks the scroll container element itself so the wheel listener re-attaches whenever
  // the workspace remounts (e.g. after leaving the coordinate studio or re-activation).
  const [mainScrollEl, setMainScrollEl] = useState<HTMLElement | null>(null);
  const setMainScrollNode = useCallback((el: HTMLElement | null) => {
    mainScrollRef.current = el;
    setMainScrollEl(el);
  }, []);
  // Zoom so the current page fills the available width of the workspace
  const fitPageToWidth = () => {
    const main = mainScrollRef.current;
    const pageEl = main?.querySelector<HTMLElement>("[data-document-page]");
    if (!main || !pageEl) return;
    const pageWidth = parseFloat(pageEl.style.width) || 820;
    const styles = getComputedStyle(main);
    const available = main.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight) - 8;
    setScale(Math.floor((available / pageWidth) * 100) / 100);
  };

  // Ctrl/Cmd + mouse wheel (or trackpad pinch) zooms the document
  useEffect(() => {
    const main = mainScrollEl;
    if (!main) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const step = Math.max(-0.1, Math.min(0.1, -e.deltaY * 0.002));
      setScaleState((prev) => {
        const value = clampZoom(prev + step);
        try {
          localStorage.setItem("church_care_zoom", String(value));
        } catch {}
        return value;
      });
    };
    main.addEventListener("wheel", onWheel, { passive: false });
    return () => main.removeEventListener("wheel", onWheel);
  }, [mainScrollEl]);
  const [appMode, setAppMode] = useState<"form" | "studio">("form");
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const [ribbonCollapsed, setRibbonCollapsed] = useState<boolean>(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<string>("تم الحفظ تلقائياً");
  const [toolsMenuOpen, setToolsMenuOpen] = useState<boolean>(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const [pagesMenuOpen, setPagesMenuOpen] = useState<boolean>(false);
  const pagesMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(event.target as Node)) {
        setToolsMenuOpen(false);
      }
      if (pagesMenuRef.current && !pagesMenuRef.current.contains(event.target as Node)) {
        setPagesMenuOpen(false);
      }
    }
    if (toolsMenuOpen || pagesMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [toolsMenuOpen, pagesMenuOpen]);

  // Toast Notification
  const [toast, setToast] = useState<{ id: number; message: string; type: "success" | "info" | "error" } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissToast = () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = null;
    setToast(null);
  };
  const showToast = (message: string, type: "success" | "info" | "error" = "success") => {
    // Restart the timer so an earlier toast's timeout never hides a newer message early.
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), message, type });
    // Errors stay longer so there is time to read them.
    toastTimerRef.current = setTimeout(() => setToast(null), type === "error" ? 6000 : 3500);
  };

  // Promise-based in-app confirmation dialog (replaces window.confirm)
  const [confirmState, setConfirmState] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const askConfirm = (options: ConfirmOptions) =>
    new Promise<boolean>((resolve) => setConfirmState({ ...options, resolve }));

  // Warm the template page images in the background so switching pages paints instantly.
  useEffect(() => {
    const warm = () => {
      for (const src of Object.values(TEMPLATE_IMAGES)) {
        const img = new Image();
        img.src = src;
        img.decode?.().catch(() => {});
      }
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(warm);
    else setTimeout(warm, 1500);
  }, []);

  // Active File Path Tracking for Instant Saving
  const [currentFilePath, setCurrentFilePath] = useState<string | null>(null);

  // References for reliable continuous AutoSaving and flush-on-close
  const dataRef = useRef<CaseStudyData>(data);
  const currentFilePathRef = useRef<string | null>(currentFilePath);
  const isInitialMount = useRef<boolean>(true);
  // The last case object written by auto-save. Updates are immutable, so comparing object
  // identity tells us whether anything changed without re-serializing MBs of embedded images.
  const lastSavedDataRef = useRef<CaseStudyData | null>(null);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(() => {
    currentFilePathRef.current = currentFilePath;
  }, [currentFilePath]);

  // Current stable record ID for library tracking
  const currentCaseId = useMemo(() => {
    return generateCaseRecordId(data, currentFilePath);
  }, [data, currentFilePath]);

  // Startup: restore the active case session (with high-resolution images) from IndexedDB, then
  // offer the emergency draft only if it holds something the restored session does not
  // (e.g. after a crash before the last auto-save). Otherwise the draft is discarded silently,
  // so the recovery dialog no longer appears after every normal restart.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let restored: CaseStudyData | null = null;
      try {
        const saved = await loadSessionFromIndexedDB();
        if (saved) {
          if (isMockTestData(saved)) {
            console.info("Purging legacy sample/mock test data from IndexedDB session");
            clearSessionFromIndexedDB().catch((err) => console.warn("Clear error:", err));
          } else if (!cancelled) {
            restored = sanitizeAndMergeCaseData(saved);
            setData(restored);
            lastSavedDataRef.current = restored;
          }
        }
      } catch (e) {
        console.warn("Failed to load IndexedDB session:", e);
      }

      try {
        const draft = await getEmergencyDraft();
        if (cancelled || !draft || !isDraftWorthRecovering(draft)) return;
        const current = restored || dataRef.current;
        if (isSameCaseContent(draft.data, current)) {
          clearEmergencyDraft().catch(() => {});
          return;
        }
        setRecoveryDraft(draft);
        setShowRecoveryModal(true);
      } catch (err) {
        console.warn("Failed to check emergency draft:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 🛡️ Periodic Auto-Recovery Draft Saver (Every 60 seconds in the background)
  useEffect(() => {
    const draftInterval = setInterval(async () => {
      if (isMockTestData(dataRef.current)) return;
      try {
        await saveEmergencyDraft(dataRef.current, currentFilePathRef.current);
      } catch (err) {
        console.warn("Auto-recovery draft warning:", err);
      }
    }, 60000);

    return () => clearInterval(draftInterval);
  }, []);

  const handleRestoreRecoveryDraft = () => {
    if (recoveryDraft) {
      const sanitized = sanitizeAndMergeCaseData(recoveryDraft.data);
      if (isChurchLocked && lockedChurchName) {
        sanitized.page1.church_name = lockedChurchName;
      }
      setData(sanitized);
      if (recoveryDraft.filePath) {
        setCurrentFilePath(recoveryDraft.filePath);
      }
      safeSaveToLocalStorage(sanitized);
      setHasUnsavedChanges(true);
      setActivePage(1);
      setShowRecoveryModal(false);
      const headName = recoveryDraft.headName || "المسودة المستعادة";
      showToast(`تمت استعادة مسودة الجلسة بنجاح (${headName})`, "success");
      clearEmergencyDraft().catch(() => {});
    }
  };

  const handleDiscardRecoveryDraft = () => {
    clearEmergencyDraft().catch(() => {});
    setShowRecoveryModal(false);
    showToast("تم إلغاء واستبعاد المسودة السابقة", "info");
  };

  const handleSelectRecentCase = (caseData: any, filePath?: string | null) => {
    const sanitized = sanitizeAndMergeCaseData(caseData);
    if (isChurchLocked && lockedChurchName) {
      sanitized.page1.church_name = lockedChurchName;
    }
    setData(sanitized);
    setCurrentFilePath(filePath || null);
    safeSaveToLocalStorage(sanitized);
    setHasUnsavedChanges(false);
    setActivePage(1);
    setShowRecentCasesModal(false);
    clearEmergencyDraft().catch(() => {});

    const headName = getHeadOfHouseholdName(sanitized) || "الحالة";
    showToast(`تم فتح حالة (${headName}) بنجاح`, "success");
  };

  const handleOpenBatchWithCases = (selectedCases: RecentCaseRecord[]) => {
    setShowRecentCasesModal(false);
    setBatchInitialCases(selectedCases);
    setShowBatchExportModal(true);
  };

  // 🔄 Continuous AutoSave Effect: debounced (800ms) syncs changes to IndexedDB & localStorage
  // Protects user work in case of sudden unexpected app exit or crash ("في حالة البرنامج قفل مره واحدة")
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      lastSavedDataRef.current = data;
      return;
    }

    // Nothing changed since the last save (e.g. the session restore that just ran)
    if (data === lastSavedDataRef.current) {
      return;
    }

    // Never auto-save mock test data
    if (isMockTestData(data)) {
      return;
    }

    setHasUnsavedChanges(true);

    const timer = setTimeout(async () => {
      try {
        setSaveStatus("جارٍ الحفظ التلقائي...");
        safeSaveToLocalStorage(data);
        lastSavedDataRef.current = data;

        // If an active file is open on disk, auto-save changes into it directly
        const isTauri =
          typeof window !== "undefined" &&
          ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

        if (isTauri && currentFilePathRef.current) {
          try {
            const { invoke } = await import("@tauri-apps/api/core");
            const jsonStr = JSON.stringify(data, null, 2);
            await invoke("save_text_file", { path: currentFilePathRef.current, content: jsonStr });
            saveCaseToLibrary(data, currentFilePathRef.current).catch(console.warn);
          } catch (fileErr) {
            console.warn("Auto-save to disk file warning:", fileErr);
          }
        }

        const now = new Date();
        const timeStr = now.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
        setSaveStatus(`تم الحفظ تلقائياً (${timeStr})`);
        setHasUnsavedChanges(false);
      } catch (err) {
        console.error("AutoSave error:", err);
        setSaveStatus("تعذر الحفظ التلقائي");
      }
    }, 800);

    return () => clearTimeout(timer);
  }, [data]);

  // 🛡️ Emergency flush on window / app unload or unexpected closure
  useEffect(() => {
    const handleBeforeUnload = () => {
      const currentData = dataRef.current;
      if (currentData && !isMockTestData(currentData)) {
        safeSaveToLocalStorage(currentData);
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  // Unified Cropper Modal State (Supports all cards & certificates dynamically)
  const [cropperModal, setCropperModal] = useState<{
    isOpen: boolean;
    binding: string;
    title: string;
    image?: string;
    defaultMode?: "id_card" | "certificate" | "free";
  }>({
    isOpen: false,
    binding: "",
    title: "",
    image: undefined,
    defaultMode: "id_card"
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Document layout (field positions), versioned and shared with batch export
  const [layout, setLayout] = useState<DocumentLayout>(loadActiveLayout);

  const handleSaveLayout = (newLayout: DocumentLayout) => {
    setLayout(newLayout);
    if (saveActiveLayout(newLayout)) {
      showToast("تم حفظ إحداثيات وتصميم الحقول بنجاح!");
    } else {
      showToast("تعذر حفظ إحداثيات الحقول", "error");
    }
  };

  const { generatePdf, isGenerating, lastResult } = useSidecar();

  const [highlightedFieldId, setHighlightedFieldId] = useState<string | null>(null);
  const [validationAlert, setValidationAlert] = useState<{
    message: string;
    fieldLabel: string;
    page: number;
    fieldId: string;
  } | null>(null);

  const handleUpdate = (updated: Partial<CaseStudyData>) => {
    // Merge + re-derive page 4 totals and page 6 links (see utils/caseData.ts → applyCaseUpdate)
    setData((prev) =>
      applyCaseUpdate(prev, updated, { lockedChurchName: isChurchLocked ? lockedChurchName : null })
    );
    setHasUnsavedChanges(true);
    setSaveStatus("تعديلات غير محفوظة (Ctrl+S للحفظ)");
  };

  const currentHusbandStatus = (data.page2?.husband?.status || "present") as HusbandStatus;
  const husbandIsAbsent = isHusbandAbsent(data.page2?.husband);

  const handleSetHusbandStatus = (newStatus: HusbandStatus) => {
    const prevHusband = data.page2?.husband || {
      name: "",
      nickname: "",
      national_id: "",
      job: "",
      salary: "",
      phone: "",
      confession_father: "",
      insurance_no: "",
      status: "present"
    };

    const updatedHusband = {
      ...prevHusband,
      status: newStatus
    };

    handleUpdate({
      page2: {
        ...data.page2,
        husband: updatedHusband
      }
    });

    const statusLabel = HUSBAND_STATUS_LABELS[newStatus] || newStatus;
    if (newStatus !== "present") {
      const wife = data.page2?.wife?.name?.trim();
      showToast(
        wife
          ? `تم تحديد حالة الزوج: (${statusLabel}) — الزوجة (${wife}) أصبحت رب الأسرة رسمياً في صفحة 6 وسجل الصرف`
          : `تم تحديد حالة الزوج: (${statusLabel}) — الزوجة أصبحت رب الأسرة رسمياً في كافة المستندات`,
        "success"
      );
    } else {
      showToast("تم ضبط حالة الزوج: متواجد (عائل الأسرة الأساسي)", "info");
    }
  };

  const handleCustomHusbandStatusChange = (text: string) => {
    const prevHusband = data.page2?.husband || {
      name: "",
      nickname: "",
      national_id: "",
      job: "",
      salary: "",
      phone: "",
      confession_father: "",
      insurance_no: "",
      status: "other"
    };

    handleUpdate({
      page2: {
        ...data.page2,
        husband: {
          ...prevHusband,
          status: "other",
          custom_status: text
        }
      }
    });
  };

  const handleAutoApplyHusbandStatusToOtherPages = () => {
    const husband = data.page2?.husband;
    const status = husband?.status || "present";
    const statusLabel = getHusbandStatusLabel(husband);
    const wifeName = data.page2?.wife?.name?.trim() || "الزوجة";

    if (status === "present") {
      showToast("الزوج مسجل كمتواجد، لا توجد أسباب استثنائية لترحيلها", "info");
      return;
    }

    const note = `الأسرة تعولها ${wifeName} نظراً لأن الزوج (${statusLabel}).`;
    const committeeReason = `الموافقة على تقديم المساعدة نظراً لغياب عائل الأسرة (الزوج ${statusLabel}) وتحمل ${wifeName} مسؤولية الأسرة بالكامل.`;

    const updatedP3 = {
      ...data.page3,
      family_members_notes: data.page3?.family_members_notes
        ? (data.page3.family_members_notes.includes(statusLabel)
            ? data.page3.family_members_notes
            : `${data.page3.family_members_notes}\n• ${note}`)
        : note,
      medical_conditions: {
        ...data.page3?.medical_conditions,
        abandoned_parent:
          status === "abandoned"
            ? "الزوج تارك المنزل والأسرة"
            : data.page3?.medical_conditions?.abandoned_parent || ""
      }
    };

    const updatedP5 = {
      ...data.page5,
      entry_reason: data.page5?.entry_reason
        ? (data.page5.entry_reason.includes(statusLabel)
            ? data.page5.entry_reason
            : `${data.page5.entry_reason}\n• ${committeeReason}`)
        : committeeReason,
      notes: data.page5?.notes
        ? (data.page5.notes.includes(statusLabel)
            ? data.page5.notes
            : `${data.page5.notes}\n• ${note}`)
        : note
    };

    handleUpdate({
      page3: updatedP3,
      page5: updatedP5
    });

    showToast("✓ تم تحديث ملاحظات صفحة 3 وقرار اللجنة في صفحة 5 بنجاح بناءً على حالة الزوج", "success");
  };

  // Safe path value reader

  // Real-time National ID Validation across all pages
  const validationErrors = useMemo(() => {
    const errs: {
      page: number;
      fieldId: string;
      label: string;
      binding: string;
      message: string;
      currentValue: string;
    }[] = [];

    for (let p = 1; p <= 6; p++) {
      const pageFields = layout[p] || [];
      for (const field of pageFields) {
        if (field.binding.includes("national_id") || field.binding.includes("nid")) {
          const val = getValueByPath(data, field.binding);
          const str = String(val || "").trim();
          if (str.length > 0) {
            const info = parseEgyptianNationalId(str);
            if (!info.isValid) {
              errs.push({
                page: p,
                fieldId: field.id,
                label: field.label || "الرقم القومي",
                binding: field.binding,
                message: info.errorMessage || "الرقم القومي غير صحيح",
                currentValue: str
              });
            }
          }
        }
      }
    }
    return errs;
  }, [data, layout]);

  // Navigate user automatically to the erroneous field and focus it
  const navigateToError = (err: { page: number; fieldId: string; label?: string; message?: string }) => {
    setActivePage(err.page);
    setHighlightedFieldId(err.fieldId);
    if (err.message) {
      setValidationAlert({
        page: err.page,
        fieldId: err.fieldId,
        fieldLabel: err.label || "الرقم القومي",
        message: err.message
      });
    }
    setTimeout(() => {
      setHighlightedFieldId(null);
    }, 4500);
  };

  // Explicit Save Feature (حفظ مباشر وسريع Ctrl+S)
  const handleSave = async () => {
    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    // If an active file is open or was previously saved, save directly to it
    if (isTauri && currentFilePath) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const jsonStr = JSON.stringify(data, null, 2);
        await invoke("save_text_file", { path: currentFilePath, content: jsonStr });

        safeSaveToLocalStorage(data);
        saveCaseToLibrary(data, currentFilePath).catch(console.warn);
        clearEmergencyDraft().catch(console.warn);
        setHasUnsavedChanges(false);
        const fileName = currentFilePath.split(/[\/\\]/).pop() || currentFilePath;
        const now = new Date();
        const timeStr = now.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
        const imgCount = countEmbeddedImages(data);
        setSaveStatus(`تم الحفظ (${timeStr})`);
        showToast(`تم حفظ التعديلات في ملف الحالة (${fileName}) بنجاح متضمناً ${imgCount} صورة مدمجة!`, "success");
        return;
      } catch (e: any) {
        console.error("Direct save error:", e);
      }
    }

    // If no file opened yet, open Save As dialog
    if (isTauri && !currentFilePath) {
      handleSaveAs();
      return;
    }

    // Web Fallback
    try {
      safeSaveToLocalStorage(data);
      saveCaseToLibrary(data, null).catch(console.warn);
      clearEmergencyDraft().catch(console.warn);
      setHasUnsavedChanges(false);
      const now = new Date();
      const timeStr = now.toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
      setSaveStatus(`تم الحفظ (${timeStr})`);
      showToast("تم حفظ الاستمارة بنجاح (Ctrl+S)", "success");
    } catch (e) {
      console.error("Save error:", e);
      showToast("تعذر الحفظ في الذاكرة المحلية", "error");
    }
  };

  // Explicit Save As Feature (حفظ دراسة الحالة بصيغة .care المخصصة أو JSON)
  const handleSaveAs = async (forceJson: boolean = false) => {
    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    const ext = forceJson ? "json" : "care";
    const defaultFileName = getCaseStudyFileName(data, ext);
    const jsonStr = JSON.stringify(data, null, 2);

    if (isTauri) {
      try {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const { invoke } = await import("@tauri-apps/api/core");

        const chosenPath = await save({
          defaultPath: defaultFileName,
          filters: forceJson
            ? [
              { name: "ملفات استمارة البحث JSON (*.json)", extensions: ["json"] },
              { name: "ملفات دراسة الحالة الكنسية (*.care)", extensions: ["care"] }
            ]
            : [
              { name: "ملفات دراسة الحالة الكنسية (*.care)", extensions: ["care"] },
              { name: "ملفات استمارة البحث JSON (*.json)", extensions: ["json"] },
              { name: "كافة ملفات الحالات (*.care, *.json)", extensions: ["care", "json"] }
            ]
        });

        if (!chosenPath) {
          // User closed or cancelled the dialog
          return;
        }

        const normalizedChosenPath = chosenPath.toLowerCase().endsWith(`.${ext}`)
          ? chosenPath
          : `${chosenPath}.${ext}`;

        // Use native Rust file writing command (bypasses all sandbox/scope limitations)
        await invoke("save_text_file", { path: normalizedChosenPath, content: jsonStr });

        setCurrentFilePath(normalizedChosenPath);
        safeSaveToLocalStorage(data);
        saveCaseToLibrary(data, normalizedChosenPath).catch(console.warn);
        clearEmergencyDraft().catch(console.warn);
        setHasUnsavedChanges(false);
        const fileName = normalizedChosenPath.split(/[\/\\]/).pop() || normalizedChosenPath;
        const imgCount = countEmbeddedImages(data);
        setSaveStatus("تم الحفظ في ملف");
        showToast(`تم حفظ ملف الحالة (${fileName}) بنجاح مع تضمين كافة الصور والبطاقات (${imgCount} صورة مدمجة)!`, "success");
        return;
      } catch (e: any) {
        console.error("Tauri save error:", e);
        showToast(`فشل حفظ الملف: ${e?.message || e}`, "error");
        return;
      }
    }

    // Web Browser Fallback
    try {
      const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = defaultFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      safeSaveToLocalStorage(data);
      saveCaseToLibrary(data, defaultFileName).catch(console.warn);
      clearEmergencyDraft().catch(console.warn);
      setHasUnsavedChanges(false);
      const imgCount = countEmbeddedImages(data);
      setSaveStatus(`تم حفظ ملف .${ext}`);
      showToast(`تم تنزيل ملف الحالة (.${ext}) متضمناً ${imgCount} صورة بنجاح!`, "success");
    } catch (err: any) {
      showToast("تعذر تنزيل الملف في المتصفح", "error");
    }
  };

  // Export 300 DPI PDF with strict validation protection and dynamic layout (Browse save dialog)
  const handleExport = async () => {
    if (validationErrors.length > 0) {
      const firstErr = validationErrors[0];
      navigateToError(firstErr);
      return;
    }
    setValidationAlert(null);

    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    const defaultFileName = getCaseStudyFileName(data, "pdf");

    let chosenPath = defaultFileName;

    if (isTauri) {
      try {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const selected = await save({
          defaultPath: defaultFileName,
          filters: [
            { name: "ملفات PDF للطباعة (300 DPI)", extensions: ["pdf"] },
            { name: "كافة الملفات (*.*)", extensions: ["*"] }
          ]
        });
        if (!selected) {
          return; // User cancelled file picker
        }
        chosenPath = selected.toLowerCase().endsWith(".pdf") ? selected : `${selected}.pdf`;
      } catch (e: any) {
        console.warn("Tauri save dialog fallback:", e);
      }
    }

    const headName = getHeadOfHouseholdName(data) || "الحالة";

    // 🚀 Open high-end loading modal immediately: blocks freezing & shows live progress
    setExportModalState({
      isOpen: true,
      isGenerating: true,
      isSuccess: false,
      caseName: headName,
      outputPath: chosenPath,
      errorMessage: null
    });

    const startTime = performance.now();
    const res = await generatePdf(data, chosenPath, undefined, layout);
    const elapsed = Math.round(performance.now() - startTime);

    if (res.status === "success") {
      setExportModalState({
        isOpen: true,
        isGenerating: false,
        isSuccess: true,
        caseName: headName,
        outputPath: res.outputPath || chosenPath,
        elapsedMs: elapsed,
        fileSizeBytes: res.sizeBytes,
        errorMessage: null
      });
      showToast(`تم تصدير ملف الـ PDF بنجاح بدقة طباعة 300 DPI في: ${chosenPath}`, "success");
    } else {
      setExportModalState({
        isOpen: true,
        isGenerating: false,
        isSuccess: false,
        caseName: headName,
        outputPath: chosenPath,
        errorMessage: res.errorMessage || "حدث خطأ أثناء تصدير الملف"
      });
      showToast(res.errorMessage || "حدث خطأ أثناء تصدير الملف", "error");
    }
  };

  // Keyboard Shortcuts (Ctrl+S: Save, Ctrl+Shift+S: Save As, Ctrl+O: Open, Ctrl+H: Case Library, Ctrl+Shift+P: Batch Export, Arrow keys: page navigation)
  // The listener is bound once and always calls the latest handler, so shortcuts never act
  // on stale state (e.g. Ctrl+S right after "Save As" must save into the newly chosen file).
  const keyDownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyDownHandlerRef.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";

      // Escape closes the topmost dismissible overlay
      if (e.key === "Escape") {
        if (cropperModal.isOpen || confirmState || showBatchExportModal) return; // these handle their own closing
        if (showAboutModal) {
          setShowAboutModal(false);
        } else if (showRecentCasesModal) {
          setShowRecentCasesModal(false);
        } else if (exportModalState.isOpen && !exportModalState.isGenerating) {
          setExportModalState((prev) => ({ ...prev, isOpen: false }));
        } else if (validationAlert) {
          setValidationAlert(null);
        } else if (toast) {
          dismissToast();
        } else {
          return;
        }
        e.preventDefault();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSaveAs();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleOpenJson();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setShowBatchExportModal(true);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        handleExport();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setShowRecentCasesModal(true);
        return;
      }

      // Zoom: Ctrl + / Ctrl - / Ctrl 0 (100%)
      if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        setScale((s) => s + 0.1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === "-" || e.key === "_")) {
        e.preventDefault();
        setScale((s) => s - 0.1);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault();
        setScale(1);
        return;
      }

      // Ctrl+F1: collapse / expand the command ribbon (as in Word)
      if ((e.metaKey || e.ctrlKey) && e.key === "F1") {
        e.preventDefault();
        setRibbonCollapsed((c) => !c);
        return;
      }

      if (!isInput) {
        const totalPages = 6 + (data.extra_pages?.length || 0);
        const overlayOpen =
          cropperModal.isOpen || confirmState || showAboutModal || showRecentCasesModal ||
          showBatchExportModal || exportModalState.isOpen || showRecoveryModal;
        if (overlayOpen) return;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setActivePage((p) => Math.min(totalPages, p + 1));
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          setActivePage((p) => Math.max(1, p - 1));
        }
      }
    };

    keyDownHandlerRef.current = handleKeyDown;
  }

  // Explicit Open Case File Feature (فتح ملف دراسة الحالة .care أو .json)
  const handleOpenJson = async () => {
    const isTauri =
      typeof window !== "undefined" &&
      ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

    if (isTauri) {
      try {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const { invoke } = await import("@tauri-apps/api/core");

        const selected = await open({
          multiple: false,
          directory: false,
          filters: [
            { name: "كافة ملفات الحالات (*.care, *.json)", extensions: ["care", "json"] },
            { name: "ملفات دراسة الحالة الكنسية (*.care)", extensions: ["care"] },
            { name: "ملفات استمارة البحث JSON (*.json)", extensions: ["json"] }
          ]
        });

        if (!selected) {
          // User cancelled or closed the file picker
          return;
        }

        const filePath = typeof selected === "string" ? selected : (selected as any).path;
        if (!filePath) return;

        const fileContent = await invoke<string>("read_text_file", { path: filePath });
        if (!fileContent || !fileContent.trim()) {
          showToast("الملف المحدد فارغ!", "error");
          return;
        }

        let parsed: any;
        try {
          parsed = JSON.parse(fileContent);
        } catch (parseErr) {
          showToast("الملف المحدد غير صالح أو تالف (ليس بتنسيق .care / JSON صحيح)", "error");
          return;
        }

        const sanitized = sanitizeAndMergeCaseData(parsed);
        if (isChurchLocked && lockedChurchName) {
          sanitized.page1.church_name = lockedChurchName;
        }
        setData(sanitized);
        setCurrentFilePath(filePath);
        safeSaveToLocalStorage(sanitized);
        saveCaseToLibrary(sanitized, filePath).catch(console.warn);
        clearEmergencyDraft().catch(console.warn);
        setHasUnsavedChanges(false);
        setActivePage(1);

        const fileName = filePath.split(/[\/\\]/).pop() || filePath;
        const headName = getHeadOfHouseholdName(sanitized) || "الحالة";
        const imgCount = countEmbeddedImages(sanitized);
        showToast(`تم فتح ملف الحالة بنجاح (${headName}): ${fileName} [مضمن به ${imgCount} صورة]`, "success");
        return;
      } catch (e: any) {
        console.error("Tauri open error:", e);
        showToast(`فشل فتح الملف: ${e?.message || e}`, "error");
        return;
      }
    }

    // Web Fallback: Click hidden file input
    fileInputRef.current?.click();
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const rawText = ev.target?.result as string;
          const parsed = JSON.parse(rawText);
          const sanitized = sanitizeAndMergeCaseData(parsed);
          if (isChurchLocked && lockedChurchName) {
            sanitized.page1.church_name = lockedChurchName;
          }
          setData(sanitized);
          safeSaveToLocalStorage(sanitized);
          saveCaseToLibrary(sanitized, file.name).catch(console.warn);
          clearEmergencyDraft().catch(console.warn);
          setHasUnsavedChanges(false);
          setActivePage(1);

          const headName = getHeadOfHouseholdName(sanitized) || "الحالة";
          showToast(`تم استيراد ملف الحالة بنجاح (${headName})`, "success");
        } catch (err) {
          showToast("تعذر قراءة ملف JSON، يرجى التأكد من صحة الملف", "error");
        }
      };
      reader.readAsText(file);
    }
    // Always reset input value to allow opening the same file again cleanly
    e.target.value = "";
  };

  // Page 1 Helper Actions
  const handleSetToday = () => {
    const now = new Date();
    const day = String(now.getDate()).padStart(2, "0");
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const year = String(now.getFullYear());
    const formatted = `${year}/${month}/${day}`;

    setData((prev) => ({
      ...prev,
      page1: {
        ...prev.page1,
        day,
        month,
        year,
        study_date: formatted
      }
    }));
    setHasUnsavedChanges(true);
    showToast(`تم تعيين تاريخ اليوم: ${formatted}`);
  };

  // Page Completion Stats Calculation
  const pageStats = useMemo(() => {
    // Page 1
    const p1 = data.page1;
    let p1Count = 0;
    if (p1.church_study_id) p1Count++;
    if (p1.church_name) p1Count++;
    if (p1.area) p1Count++;
    if (p1.responsible_priest) p1Count++;
    if (data.husband_id_image) p1Count++;
    if (data.husband_id_back_image) p1Count++;
    if (data.wife_id_image) p1Count++;
    if (data.wife_id_back_image) p1Count++;
    const p1Pct = Math.round((p1Count / 8) * 100);

    // Page 2
    const p2 = data.page2;
    let p2Count = 0;
    if (p2.husband.name) p2Count++;
    if (p2.husband.national_id) p2Count++;
    if (p2.wife.name) p2Count++;
    if (p2.wife.national_id) p2Count++;
    if (p2.address.street) p2Count++;
    const p2Pct = Math.round((p2Count / 5) * 100);

    // Page 3
    const p3 = data.page3;
    const p3Pct = (p3.family_members?.length || 0) > 0 || p3.housing_description ? 100 : 30;

    // Page 4
    const p4 = data.page4;
    const p4Pct = p4.income.total_income || p4.expenses.total_expenses ? 100 : 20;

    // Page 5
    const p5 = data.page5;
    const p5Pct = p5.approved_amount || p5.entry_reason ? 100 : 20;

    // Page 6
    const p6 = data.page6;
    const p6Pct = (p6.aid_ledger?.length || 0) > 0 || p6.family_head ? 100 : 20;

    const overall = Math.round((p1Pct + p2Pct + p3Pct + p4Pct + p5Pct + p6Pct) / 6);

    return {
      pages: [p1Pct, p2Pct, p3Pct, p4Pct, p5Pct, p6Pct],
      overall
    };
  }, [data]);

  // Extra pages are inserted into their own group so the order is always:
  // monthly ledgers → ID cards → birth certificates (in the app and in the PDF).
  const addExtraPage = (createPage: (current: CaseStudyData) => ExtraPage, message: (pageNo: number) => string) => {
    const page = createPage(data);
    const { index } = insertExtraPage(data.extra_pages, page);
    setData((prev) => ({ ...prev, extra_pages: insertExtraPage(prev.extra_pages, page).pages }));
    const pageNo = extraIndexToPageNumber(index);
    setActivePage(pageNo);
    setHasUnsavedChanges(true);
    showToast(message(pageNo), "success");
  };

  // "تكرار سجل الصرف": always adds a new monthly ledger page (never copies another page type)
  const handleDuplicateLastPage = () =>
    addExtraPage(createLedgerPage, (n) => `تمت إضافة سجل صرف جديد لشهر جديد (صفحة ${n}) بنجاح!`);

  // Add ID Cards Page (Vertical, 8 boxes)
  const handleAddIdCardsPage = () =>
    addExtraPage((d) => createIdCardsPage(d.extra_pages), (n) => `تمت إضافة صفحة البطايق (8 بطاقات - رأسي) برقم ${n}!`);

  // Add Birth Certificates Page (Portrait A4, 2 stacked boxes)
  const handleAddBirthCertsPage = () =>
    addExtraPage((d) => createBirthCertsPage(d.extra_pages), (n) => `تمت إضافة صفحة شهادات الميلاد برقم ${n}!`);

  // Start a new, empty case study (asks first)
  const handleNewCase = async () => {
    const headName = getHeadOfHouseholdName(data);
    const ok = await askConfirm({
      title: "بدء بحث جديد فارغ؟",
      message: (
        <>
          سيتم تفريغ كافة الحقول{headName ? <> الخاصة بحالة <b className="text-amber-300">{headName}</b></> : null} والبدء باستمارة فارغة.
          {currentFilePath
            ? " التعديلات محفوظة تلقائياً في ملف الحالة المفتوح."
            : " هذه الحالة غير محفوظة في ملف، يُفضل حفظها أولاً (Ctrl+S) إذا كنت ترغب بالاحتفاظ بها."}
        </>
      ),
      confirmLabel: "تفريغ والبدء من جديد",
      tone: "danger"
    });
    if (!ok) return;
    const newEmpty = getCleanInitialState(isChurchLocked && lockedChurchName ? lockedChurchName : null);
    setData(newEmpty);
    setCurrentFilePath(null);
    setActivePage(1);
    safeSaveToLocalStorage(newEmpty);
    await clearSessionFromIndexedDB().catch((err) => console.warn("Clear session error:", err));
    await clearEmergencyDraft().catch((err) => console.warn("Clear draft error:", err));
    setHasUnsavedChanges(false);
    setSaveStatus("بحث جديد فارغ");
    showToast("تم تفريغ كافة الحقول والبدء ببحث جديد فارغ بنجاح", "info");
  };

  // Delete Extra Page
  const handleDeleteExtraPage = async (extraPageIndex: number) => {
    const target = data.extra_pages?.[extraPageIndex];
    const ok = await askConfirm({
      title: `حذف الصفحة ${7 + extraPageIndex}${target?.title ? ` (${target.title})` : ""}؟`,
      message: "سيتم حذف هذه الصفحة الإضافية وكل ما بها من بيانات أو صور من الاستمارة الحالية.",
      confirmLabel: "حذف الصفحة",
      tone: "danger"
    });
    if (!ok) return;
    setData((prev) => {
      const updated = [...(prev.extra_pages || [])];
      updated.splice(extraPageIndex, 1);
      return { ...prev, extra_pages: updated };
    });
    const updated = (data.extra_pages || []).filter((_, i) => i !== extraPageIndex);
    setActivePage((prev) => Math.max(1, Math.min(prev, 6 + updated.length)));
    setHasUnsavedChanges(true);
    showToast("تم حذف الصفحة الإضافية بنجاح", "info");
  };

  const pages = useMemo(() => {
    const basePages = [
      { id: 1, title: "1. الأساسية والبطاقات", sub: "البيانات وبطاقات الرقم القومي", icon: Home, isDeletable: false, extraIdx: -1 },
      { id: 2, title: "2. الزوجان والسكن", sub: "الزوجان والبيانات والتموين", icon: Users, isDeletable: false, extraIdx: -1 },
      { id: 3, title: "3. الأبناء والحالة", sub: "الأبناء والحالة الصحية", icon: UserCheck, isDeletable: false, extraIdx: -1 },
      { id: 4, title: "4. المساعدات والميزانية", sub: "مساعدات الكنائس والدخل", icon: Coins, isDeletable: false, extraIdx: -1 },
      { id: 5, title: "5. قرارات اللجنة", sub: "توصيات وموافقة اللجنة", icon: Scale, isDeletable: false, extraIdx: -1 },
      { id: 6, title: "6. سجل المساعدات الشهرية", sub: "سجل الصرف والتوقيعات", icon: FileSignature, isDeletable: false, extraIdx: -1 }
    ];

    const extraItems = (data.extra_pages || []).map((ep, idx) => {
      const pageId = 7 + idx;
      let icon = CopyPlus;
      let sub = "سجل صرف إضافي";
      if (ep.type === "id_cards") {
        icon = CreditCard;
        sub = "8 بطاقات رقم قومي (عمودي)";
      } else if (ep.type === "birth_certs") {
        icon = FileSpreadsheet;
        sub = "شهادات ميلاد مميكنة";
      }

      const cleanTitle = ep.title ? ep.title.replace(" (رأسي)", "").replace(" (أفقي)", "") : "شهادات الميلاد";

      return {
        id: pageId,
        title: `${pageId}. ${cleanTitle}`,
        sub,
        icon,
        isDeletable: true,
        extraIdx: idx
      };
    });

    return [...basePages, ...extraItems];
  }, [data.extra_pages]);

  // 🛡️ ZERO DOM LEAKAGE GATE:
  // If verifying or unlicensed, DO NOT RENDER A SINGLE PIXEL OR ELEMENT of the application workspace!
  if (isVerifyingLicense) {
    return (
      <div dir="rtl" className="h-screen w-screen bg-slate-950 flex flex-col items-center justify-center text-white select-none font-['IBM_Plex_Sans_Arabic']">
        <div className="w-16 h-16 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 mb-4 animate-pulse">
          <ShieldCheck className="w-9 h-9" />
        </div>
        <p className="text-base font-bold text-white mb-1">خدمة القلب المتسع</p>
        <p className="text-xs text-slate-400">جاري التحقق من أمان الترخيص المشفر بالعتاد...</p>
      </div>
    );
  }

  if (!isLicensed && !isTransitioningToLock) {
    return (
      <div dir="rtl" className="h-screen w-screen bg-slate-950 flex items-center justify-center p-4 select-none font-['IBM_Plex_Sans_Arabic']">
        {/* ONLY ActivationModal exists in the DOM tree. The app workspace, canvas, forms, and data DO NOT EXIST IN DOM. */}
        <ActivationModal
          isOpen={true}
          reason={licenseReason}
          onActivated={(clientName) => {
            setIsLicensed(true);
            isLicensedRef.current = true;
            isTransitioningRef.current = false;
            setLicensedClientName(clientName);
            setLicenseReason(null);
            setShowActivationModal(false);
            showToast(`تم تفعيل البرنامج بنجاح (${clientName})!`, "success");
          }}
        />
      </div>
    );
  }

  // If in Visual Studio mode, render the Drag-and-Drop Studio directly
  if (appMode === "studio") {
    return (
      <React.Suspense
        fallback={
          <div className="h-screen w-screen bg-slate-950 flex flex-col items-center justify-center text-amber-400 gap-3 font-medium">
            <div className="w-8 h-8 border-2 border-amber-500 border-t-transparent rounded-full animate-spin"></div>
            <span>جاري تحميل استوديو الإحداثيات...</span>
          </div>
        }
      >
        <VisualCoordinateStudio
          layout={layout}
          onSaveLayout={handleSaveLayout}
          onCloseStudio={() => setAppMode("form")}
          currentPage={activePage}
        />
      </React.Suspense>
    );
  }

  return (
    <div
      dir="rtl"
      className={`h-screen w-screen overflow-hidden bg-slate-950 text-slate-100 font-['IBM_Plex_Sans_Arabic'] flex flex-col antialiased selection:bg-amber-500 selection:text-black transition-all duration-700 ease-out relative ${isTransitioningToLock ? "filter blur-xl scale-95 opacity-25 pointer-events-none" : "animate-in fade-in duration-500"
        }`}
    >
      {/* If currently transitioning to lock, render the ActivationModal overlay on top smoothly */}
      {isTransitioningToLock && (
        <React.Suspense fallback={null}>
          <ActivationModal
            isOpen={true}
            reason={licenseReason}
            onActivated={(clientName) => {
              setIsLicensed(true);
              isLicensedRef.current = true;
              isTransitioningRef.current = false;
              setLicensedClientName(clientName);
              setLicenseReason(null);
              setIsTransitioningToLock(false);
              setShowActivationModal(false);
              showToast(`تم تفعيل البرنامج بنجاح (${clientName})!`, "success");
            }}
          />
        </React.Suspense>
      )}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileImport}
        accept=".care,.json"
        className="hidden"
      />

      {/* ==================================================================== */}
      {/* 1. ELEGANT STREAMLINED APPLICATION HEADER                           */}
      {/* ==================================================================== */}
      {/* ==================================================================== */}
      {/* 1. MICROSOFT WORD / OFFICE 365 TOP TITLE BAR                         */}
      {/* ==================================================================== */}
      <div className="h-10 bg-slate-900 border-b border-slate-800 px-3 flex items-center justify-between select-none z-40 shrink-0 text-xs">
        {/* Right (RTL): App Emblem, Quick Save & Auto-Save */}
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div 
            onClick={() => setShowAboutModal(true)}
            className="flex items-center gap-2 cursor-pointer group"
            title="حول البرنامج ومعلومات الترخيص"
          >
            <div className="w-6 h-6 rounded-lg bg-gradient-to-tr from-amber-500 to-amber-300 flex items-center justify-center text-slate-950 font-bold shadow-sm group-hover:scale-105 transition-transform">
              <HeartHandshake className="w-3.5 h-3.5" />
            </div>
            <span className="font-bold text-white tracking-wide text-xs group-hover:text-amber-300 transition-colors">
              خدمة أخوة الرب
            </span>
          </div>

          <div className="h-3.5 w-px bg-slate-800" />

          {/* Quick Save Button (Word Quick Access) */}
          <button
            type="button"
            onClick={handleSave}
            className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-amber-400 transition-colors cursor-pointer"
            title="حفظ سريع (Ctrl+S)"
          >
            <Save className="w-3.5 h-3.5 text-amber-400" />
          </button>

          {/* Quick Recent Cases Button */}
          <button
            type="button"
            onClick={() => setShowRecentCasesModal(true)}
            className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-indigo-400 transition-colors cursor-pointer"
            title="مكتبة الحالات السريعة (Ctrl+H)"
          >
            <FolderClock className="w-3.5 h-3.5 text-indigo-400" />
          </button>

          {/* Quick Batch Export Button */}
          <button
            type="button"
            onClick={() => setShowBatchExportModal(true)}
            className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-amber-400 transition-colors cursor-pointer"
            title="طباعة وتصدير مجمّع بدفعات PDF (Ctrl+Shift+P)"
          >
            <Printer className="w-3.5 h-3.5 text-amber-400" />
          </button>

          {/* Auto-save status indicator */}
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-slate-950/70 border border-slate-800 text-[10px] text-slate-400 font-medium">
            <span className={`w-1.5 h-1.5 rounded-full ${hasUnsavedChanges ? "bg-amber-400 animate-pulse" : "bg-emerald-400"}`} />
            <span>{hasUnsavedChanges ? "تعديلات غير محفوظة" : "حفظ تلقائي: تم الحفظ"}</span>
          </div>
        </div>

        {/* Center: Document Title & Church Name (Word Document Titlebar) */}
        <div className="hidden md:flex items-center justify-center gap-2 text-xs font-semibold text-slate-300 flex-1 px-4 truncate">
          <span className="text-white font-bold truncate max-w-sm">
            {lockedChurchName || data.page1.church_name || "كنيسة معتمدة"}
          </span>
          <span className="text-slate-600">•</span>
          <span className="text-slate-300 text-[11px] font-mono font-bold whitespace-nowrap">
            {data.page1.church_study_id ? `دراسة حالة #${data.page1.church_study_id}` : "دراسة حالة جديدة"}
          </span>
          <span className="text-slate-600">•</span>
          <span className="text-amber-300 text-[11px] font-bold truncate max-w-[220px] flex items-center gap-1">
            <Users className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>{getHeadOfHouseholdName(data) ? `رب الأسرة: ${getHeadOfHouseholdName(data)}` : "حالة جديدة"}</span>
          </span>
          <span className="text-slate-600">•</span>
          <span className="text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full font-medium whitespace-nowrap">
            القلب المتسع 2026
          </span>
        </div>

        {/* Left (RTL): License badge & Window/About action */}
        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
          <button
            type="button"
            onClick={() => setShowAboutModal(true)}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-slate-950/80 hover:bg-slate-800 border border-slate-800 hover:border-slate-700 text-slate-300 hover:text-white transition-all cursor-pointer text-[11px]"
            title="بيانات ترخيص البرنامج والإصدار"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span className="max-w-[160px] truncate">{licensedClientName || "ترخيص معتمد"}</span>
          </button>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* 2. MICROSOFT WORD RIBBON TABS STRIP                                  */}
      {/* ==================================================================== */}
      <div className="h-9 bg-slate-950 border-b border-slate-800 px-3 flex items-center justify-between select-none z-30 shrink-0">
        <div className="flex items-center h-full overflow-x-auto scrollbar-none gap-2">
          {/* Word-Style Navigation Pane Toggle Button (Placed prominently on the RIGHT) */}
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${sidebarOpen
              ? "bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm"
              : "bg-slate-900 text-slate-300 hover:text-amber-300 hover:bg-slate-800 border border-slate-800"
              }`}
            title="إظهار / إخفاء لوحة التنقل (Navigation Pane)"
          >
            {sidebarOpen ? <PanelRightClose className="w-3.5 h-3.5 text-amber-400" /> : <PanelRightOpen className="w-3.5 h-3.5 text-slate-400" />}
            <span>لوحة التنقل</span>
          </button>

          <div className="h-3.5 w-px bg-slate-800 shrink-0" />

          {/* Form Pages Tabs (Word-style navigation) */}
          <nav className="flex items-center h-full">
            {pages.map((p) => {
              const Icon = p.icon;
              const isActive = activePage === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActivePage(p.id)}
                  className={`h-full px-3 text-xs font-medium transition-all cursor-pointer flex items-center gap-1.5 border-b-2 whitespace-nowrap ${isActive
                    ? "bg-slate-900 text-amber-400 font-bold border-amber-400"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-900/50 border-transparent"
                    }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${isActive ? "text-amber-400" : "text-slate-400"}`} />
                  <span>{p.title}</span>
                  {p.id <= 6 && (
                    <span
                      aria-label={`اكتمال الصفحة ${pageStats.pages[p.id - 1]}%`}
                      title={`اكتمال الصفحة ${pageStats.pages[p.id - 1]}%`}
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        pageStats.pages[p.id - 1] >= 100
                          ? "bg-emerald-400"
                          : pageStats.pages[p.id - 1] >= 50
                            ? "bg-amber-400"
                            : "bg-slate-600"
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Left (RTL): Status badge & validation */}
        <div className="flex items-center gap-2 shrink-0">
          {validationErrors.length === 0 ? (
            <span className="hidden sm:flex items-center gap-1 text-[11px] text-emerald-400 bg-emerald-950/40 px-2 py-0.5 rounded border border-emerald-800/40 font-medium whitespace-nowrap">
              <ShieldCheck className="w-3 h-3 text-emerald-400" />
              <span>مدققة ✓</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => navigateToError(validationErrors[0])}
              className="flex items-center gap-1 text-[11px] font-bold text-rose-300 bg-rose-950/70 hover:bg-rose-900/80 px-2.5 py-0.5 rounded border border-rose-600/60 shadow-sm cursor-pointer whitespace-nowrap"
              title="انقر لتصحيح الرقم القومي"
            >
              <AlertTriangle className="w-3 h-3 text-rose-400" />
              <span>{validationErrors.length} رقم به خطأ</span>
            </button>
          )}
        </div>
      </div>

      {/* ==================================================================== */}
      {/* 3. MICROSOFT WORD / OFFICE COMMAND RIBBON (The Command Toolbar)      */}
      {/* ==================================================================== */}
      {!ribbonCollapsed ? (
        <div className="h-20 bg-slate-900/95 border-b border-slate-800 px-3 flex items-stretch justify-between select-none z-20 shrink-0 backdrop-blur-md overflow-x-auto scrollbar-none">
          <div className="flex items-stretch gap-2 py-1">
            {/* Group 1: Document & File Operations (ملفات البحث والمستند) */}
            <div className="flex flex-col justify-between px-2.5 py-0.5 bg-slate-950/40 rounded-xl border border-slate-800/80">
              <div className="flex items-center gap-1.5 flex-1">
                {/* 1. Hero CTA: Export PDF (Browse) */}
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={handleExport}
                  className="group relative flex flex-col items-center justify-center px-4 py-1 rounded-xl bg-gradient-to-b from-amber-400 via-amber-300 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-slate-950 font-extrabold shadow-md shadow-amber-500/25 ring-1 ring-amber-300/70 cursor-pointer active:scale-95 transition-all disabled:opacity-50 h-[48px] min-w-[85px]"
                  title="تصدير استمارة البحث كاملة كملف PDF عالي الدقة (300 DPI) مع تحديد مجلد الحفظ (Browse) (Ctrl+P)"
                >
                  <div className="flex items-center gap-1">
                    <FileDown className={`w-4 h-4 text-slate-950 ${isGenerating ? "animate-bounce" : "group-hover:-translate-y-0.5 transition-transform"}`} />
                    <span className="text-[11.5px] font-black tracking-tight whitespace-nowrap">
                      {isGenerating ? "جارٍ التصدير..." : "تصدير PDF"}
                    </span>
                  </div>
                  <span className="text-[8.5px] font-bold text-amber-950/90 bg-amber-200/70 px-1.5 py-0.2 rounded mt-0.5 whitespace-nowrap">
                    300 DPI (Browse)
                  </span>
                </button>

                {/* 2. Batch Export / Merge (طباعة مجمعة) */}
                <button
                  type="button"
                  onClick={() => setShowBatchExportModal(true)}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-amber-950/40 text-slate-200 hover:text-amber-300 border border-slate-800 hover:border-amber-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[76px]"
                  title="طباعة وتصدير مجمّع لعدة ملفات دراسة حالة في ملف PDF واحد للجنة (Ctrl+Shift+P)"
                >
                  <Printer className="w-4 h-4 text-amber-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">طباعة مجمعة</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-amber-300/80 -mt-0.5 whitespace-nowrap">(Batch PDF)</span>
                </button>

                {/* 3. Case Library (مكتبة الحالات) */}
                <button
                  type="button"
                  onClick={() => setShowRecentCasesModal(true)}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-indigo-950/40 text-slate-200 hover:text-indigo-300 border border-slate-800 hover:border-indigo-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[76px]"
                  title="مدير الحالات السريع: فتح والبحث في آخر الحالات المعدلة بالاسم والرقم القومي وكود الرعاية (Ctrl+H)"
                >
                  <FolderClock className="w-4 h-4 text-indigo-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">مكتبة الحالات</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-indigo-300/80 -mt-0.5 whitespace-nowrap">(Ctrl+H)</span>
                </button>

                {/* 4. Save .care (Browse) */}
                <button
                  type="button"
                  onClick={() => handleSaveAs(false)}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-emerald-950/40 text-slate-200 hover:text-emerald-300 border border-slate-800 hover:border-emerald-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[76px]"
                  title="حفظ بيانات دراسة الحالة كملف (.care) مع تحديد مكان الحفظ والمجلد (Browse)"
                >
                  <Save className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">حفظ .care</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-emerald-300/80 -mt-0.5 whitespace-nowrap">(Browse)</span>
                </button>

                {/* 5. Open Study File (Ctrl+O) */}
                <button
                  type="button"
                  onClick={handleOpenJson}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-sky-950/40 text-slate-200 hover:text-sky-300 border border-slate-800 hover:border-sky-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[72px]"
                  title="فتح واستيراد ملف دراسة حالة سابق بصيغة .care أو .json (Ctrl+O)"
                >
                  <FolderOpen className="w-4 h-4 text-sky-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">فتح ملف</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-sky-300/80 -mt-0.5 whitespace-nowrap">(Ctrl+O)</span>
                </button>

                {/* 6. New Case Study (بحث جديد) */}
                <button
                  type="button"
                  onClick={handleNewCase}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-rose-950/40 text-slate-300 hover:text-rose-300 border border-slate-800 hover:border-rose-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[72px]"
                  title="تفريغ كافة الحقول والبدء ببحث جديد فارغ"
                >
                  <RotateCcw className="w-4 h-4 text-rose-400/90 group-hover:-rotate-45 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap text-rose-300">بحث جديد</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-rose-300/80 -mt-0.5 whitespace-nowrap">(استمارة فارغة)</span>
                </button>
              </div>
              <span className="text-[9.5px] text-slate-400 text-center font-bold block pt-0.5 border-t border-slate-800/60 tracking-wide">
                ملفات البحث والطباعة المجمعة
              </span>
            </div>

            {/* Group 2: Insert & Manage Extra Pages (إدراج وتكرار الصفحات) */}
            <div className="flex flex-col justify-between px-2.5 py-0.5 bg-slate-950/40 rounded-xl border border-slate-800/80">
              <div className="flex items-center gap-1.5 flex-1">
                {/* 5. Duplicate Ledger Page */}
                <button
                  type="button"
                  onClick={handleDuplicateLastPage}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-emerald-950/40 text-slate-200 hover:text-emerald-300 border border-slate-800 hover:border-emerald-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[90px]"
                  title="تكرار صفحة سجل المساعدات الشهرية لصرف شهر جديد بنفس البيانات"
                >
                  <CopyPlus className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">تكرار سجل الصرف</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-emerald-300/80 -mt-0.5 whitespace-nowrap">(شهر جديد)</span>
                </button>

                {/* 6. Add ID Cards Page (8) */}
                <button
                  type="button"
                  onClick={handleAddIdCardsPage}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-amber-950/40 text-slate-200 hover:text-amber-300 border border-slate-800 hover:border-amber-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[85px]"
                  title="إدراج صفحة بطاقات رقم قومي ملونة (تتسع لـ 8 بطاقات)"
                >
                  <CreditCard className="w-4 h-4 text-amber-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">صفحة بطاقات</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-amber-300/80 -mt-0.5 whitespace-nowrap">(8 بطاقات)</span>
                </button>

                {/* 7. Add Birth Certificates Page */}
                <button
                  type="button"
                  onClick={handleAddBirthCertsPage}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-sky-950/40 text-slate-200 hover:text-sky-300 border border-slate-800 hover:border-sky-500/50 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[85px]"
                  title="إدراج صفحة إضافية لشهادات ميلاد الأبناء المميكنة"
                >
                  <FileSpreadsheet className="w-4 h-4 text-sky-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">شهادات ميلاد</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-sky-300/80 -mt-0.5 whitespace-nowrap">(إدراج صفحة)</span>
                </button>
              </div>
              <span className="text-[9.5px] text-slate-400 text-center font-bold block pt-0.5 border-t border-slate-800/60 tracking-wide">
                إدراج وتكرار الصفحات
              </span>
            </div>

            {/* Group 3: System & Info (معلومات) - Coordinate Studio is hidden! */}
            <div className="flex flex-col justify-between px-2.5 py-0.5 bg-slate-950/40 rounded-xl border border-slate-800/80">
              <div className="flex items-center gap-1.5 flex-1">
                <button
                  type="button"
                  onClick={() => setShowAboutModal(true)}
                  className="group flex flex-col items-center justify-center px-3 py-1 rounded-xl bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-800 hover:border-slate-700 cursor-pointer transition-all active:scale-95 h-[48px] min-w-[72px]"
                  title="بيانات ترخيص البرنامج والإصدار وجهة الاعتماد"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
                  <span className="text-[10.5px] font-bold mt-0.5 whitespace-nowrap">حول البرنامج</span>
                  <span className="text-[8.5px] text-slate-400 group-hover:text-slate-300 -mt-0.5 whitespace-nowrap">(الترخيص)</span>
                </button>
              </div>
              <span className="text-[9.5px] text-slate-400 text-center font-bold block pt-0.5 border-t border-slate-800/60 tracking-wide">
                معلومات
              </span>
            </div>
          </div>

          {/* Far Left: Ribbon Collapse Toggle (Like Word Ctrl+F1) */}
          <div className="flex items-center pl-1">
            <button
              type="button"
              onClick={() => setRibbonCollapsed(!ribbonCollapsed)}
              className="p-2 rounded-xl hover:bg-slate-800 text-slate-400 hover:text-white transition-all cursor-pointer"
              title="طي / إظهار شريط الأوامر (Ctrl+F1)"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : (
        /* Collapsed Ribbon Minimal Bar */
        <div className="h-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-end px-3">
          <button
            type="button"
            onClick={() => setRibbonCollapsed(false)}
            className="text-[10px] text-slate-400 hover:text-amber-400 flex items-center gap-1 cursor-pointer py-0.5"
            title="توسيع شريط الأوامر"
          >
            <ChevronDown className="w-3.5 h-3.5" />
            <span>عرض شريط الأوامر</span>
          </button>
        </div>
      )}

      {/* ==================================================================== */}
      {/* 4. MAIN WORKSPACE & NAVIGATION PANE                                  */}
      {/* ==================================================================== */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Right Collapsible Sidebar: Microsoft Word-Style Navigation Pane (لوحة التنقل) */}
        <aside
          className={`shrink-0 h-full bg-slate-900/95 border-l border-slate-800 flex flex-col transition-all duration-300 z-20 ${sidebarOpen ? "w-72 lg:w-76" : "w-0 overflow-hidden border-none"
            }`}
        >
          {sidebarOpen && (
            <div className="p-3 space-y-4 overflow-y-auto flex-1 min-h-0 select-none">
              {/* Navigation Pane Header */}
              <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-amber-400" />
                  <span className="text-xs font-bold text-slate-200">لوحة التنقل</span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 bg-slate-950 px-2 py-0.5 rounded border border-slate-800">
                  الصفحة {activePage} من {pages.length}
                </span>
              </div>

              {/* Overall completion */}
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-slate-300">اكتمال الاستمارة</span>
                  <span className={`font-mono font-bold ${pageStats.overall >= 100 ? "text-emerald-400" : "text-amber-400"}`}>
                    {pageStats.overall}%
                  </span>
                </div>
                <div
                  className="h-1.5 rounded-full bg-slate-800 overflow-hidden"
                  role="progressbar"
                  aria-valuenow={pageStats.overall}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="نسبة اكتمال الاستمارة"
                >
                  <div
                    className={`h-full rounded-full transition-[width] duration-500 ${pageStats.overall >= 100 ? "bg-emerald-400" : "bg-amber-400"}`}
                    style={{ width: `${pageStats.overall}%` }}
                  />
                </div>
                {validationErrors.length > 0 && (
                  <button
                    type="button"
                    onClick={() => navigateToError(validationErrors[0])}
                    className="w-full flex items-center gap-1.5 text-[10.5px] font-bold text-rose-300 hover:text-rose-200 cursor-pointer"
                  >
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span>{validationErrors.length} رقم قومي يحتاج تصحيح — انقر للانتقال</span>
                  </button>
                )}
              </div>

              {/* Pages Navigator Checklist */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-semibold text-slate-400">
                    أقسام الاستمارة ({pages.length} صفحات)
                  </span>
                </div>

                <div className="space-y-1">
                  {pages.map((p) => {
                    const Icon = p.icon;
                    const isActive = activePage === p.id;

                    return (
                      <div
                        key={p.id}
                        className={`w-full text-right p-2 rounded-xl text-xs transition-all flex items-center justify-between border group ${isActive
                          ? "bg-amber-500/15 border-amber-500/50 text-white font-bold shadow-sm ring-1 ring-amber-500/30"
                          : "bg-slate-950/40 border-slate-800/60 text-slate-300 hover:bg-slate-800/70 hover:text-white"
                          }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActivePage(p.id)}
                          className="flex items-center gap-2.5 flex-1 min-w-0 text-right cursor-pointer"
                        >
                          <div
                            className={`p-1.5 rounded-lg shrink-0 ${isActive
                              ? "bg-amber-500 text-slate-950 font-bold"
                              : "bg-slate-800 text-slate-400"
                              }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                          </div>
                          <div className="truncate flex-1 min-w-0">
                            <div className="font-bold truncate text-xs">{p.title}</div>
                            <div className="text-[10px] text-slate-400 font-normal truncate">{p.sub}</div>
                            {p.id <= 6 && (
                              <div className="mt-1 h-1 rounded-full bg-slate-800 overflow-hidden" aria-hidden="true">
                                <div
                                  className={`h-full rounded-full ${pageStats.pages[p.id - 1] >= 100 ? "bg-emerald-400" : "bg-amber-400/80"}`}
                                  style={{ width: `${pageStats.pages[p.id - 1]}%` }}
                                />
                              </div>
                            )}
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {p.isDeletable && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteExtraPage(p.extraIdx);
                              }}
                              className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 transition-colors opacity-60 group-hover:opacity-100 cursor-pointer"
                              title="حذف هذه الصفحة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {isActive && (
                            <div className="w-1.5 h-5 rounded-full bg-amber-400 shrink-0" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Document Overview Summary Widget */}
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-[11px] space-y-2">
                <span className="font-bold text-slate-300 flex items-center gap-1.5">
                  <FileBadge className="w-3.5 h-3.5 text-amber-400" />
                  <span>ملخص المستندات</span>
                </span>
                <div className="grid grid-cols-2 gap-2 text-[10px]">
                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-slate-400 block">البطاقات المرفقة:</span>
                    <span className={`font-bold ${data.husband_id_image && data.wife_id_image ? "text-emerald-400" : "text-amber-400"}`}>
                      {(data.husband_id_image ? 1 : 0) + (data.husband_id_back_image ? 1 : 0) + (data.wife_id_image ? 1 : 0) + (data.wife_id_back_image ? 1 : 0)} من 4
                    </span>
                  </div>
                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-slate-400 block">أفراد الأسرة:</span>
                    <span className="font-bold text-white">
                      {data.page3?.family_members?.length || 0} أفراد
                    </span>
                  </div>
                </div>
              </div>

              {/* Keyboard Shortcuts Guide */}
              <div className="p-3 rounded-xl bg-slate-950/50 border border-slate-800 text-[11px] text-slate-400 space-y-1.5">
                <span className="font-semibold text-slate-300 block mb-1">اختصارات لوحة المفاتيح</span>
                <div className="flex items-center justify-between">
                  <span>حفظ الاستمارة:</span>
                  <kbd className="bg-slate-800 px-1.5 py-0.5 rounded text-amber-400 font-mono text-[10px]">Ctrl+S</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>حفظ باسم:</span>
                  <kbd className="bg-slate-800 px-1.5 py-0.5 rounded text-amber-400 font-mono text-[10px]">Ctrl+Shift+S</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>تصدير PDF:</span>
                  <kbd className="bg-slate-800 px-1.5 py-0.5 rounded text-amber-400 font-mono text-[10px]">Ctrl+P</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>التنقل بين الصفحات:</span>
                  <span className="font-mono text-slate-300 text-[10px]">◀ ▶</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>الحقل التالي / السابق:</span>
                  <kbd className="bg-slate-800 px-1.5 py-0.5 rounded text-amber-400 font-mono text-[10px]">Enter / Shift+Enter</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>تكبير / تصغير:</span>
                  <kbd className="bg-slate-800 px-1.5 py-0.5 rounded text-amber-400 font-mono text-[10px]">Ctrl + عجلة الماوس</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>إخفاء شريط الأوامر:</span>
                  <kbd className="bg-slate-800 px-1.5 py-0.5 rounded text-amber-400 font-mono text-[10px]">Ctrl+F1</kbd>
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* Central Workspace: Document Canvas & Interactive Viewport */}
        <div className="flex-1 flex flex-col min-h-0 h-full overflow-hidden relative bg-[#0b0e14]">
          {/* Toast Notification Banner */}
          {toast && (
            <div
              key={toast.id}
              role={toast.type === "error" ? "alert" : "status"}
              aria-live={toast.type === "error" ? "assertive" : "polite"}
              onClick={dismissToast}
              title="انقر للإغلاق"
              className={`fixed top-28 left-1/2 -translate-x-1/2 z-50 max-w-[min(640px,90vw)] px-4 py-2.5 rounded-2xl shadow-2xl backdrop-blur-xl border flex items-center gap-2.5 text-xs font-bold leading-5 cursor-pointer animate-in fade-in slide-in-from-top-3 ${toast.type === "success"
                ? "bg-emerald-950/90 text-emerald-200 border-emerald-500"
                : toast.type === "error"
                  ? "bg-rose-950/90 text-rose-200 border-rose-500"
                  : "bg-slate-900/90 text-amber-200 border-amber-500"
                }`}
            >
              {toast.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ) : toast.type === "error" ? (
                <AlertCircle className="w-4 h-4 text-rose-400" />
              ) : (
                <Info className="w-4 h-4 text-amber-400" />
              )}
              <span>{toast.message}</span>
            </div>
          )}

          {/* Main Canvas Container - ONLY this area scrolls when scrolling down */}
          <main
            ref={setMainScrollNode}
            className="flex-1 min-h-0 overflow-y-auto overflow-x-auto py-6 px-4 md:px-8 flex flex-col items-center"
          >
            {/* Validation Alert Banner */}
            {validationAlert && (
              <div className="w-full max-w-4xl mb-4 p-3 rounded-2xl bg-gradient-to-r from-rose-950/95 to-slate-900/95 text-white shadow-2xl border border-rose-500 flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-4 backdrop-blur-lg">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-rose-600/30 rounded-xl shrink-0 border border-rose-500/50">
                    <AlertCircle className="w-5 h-5 text-rose-400 animate-bounce" />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-rose-300">
                      يوجد خطأ في ({validationAlert.fieldLabel} - صفحة {validationAlert.page})
                    </div>
                    <div className="text-[11px] text-rose-100/90 font-medium">
                      {validationAlert.message}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => navigateToError({ page: validationAlert.page, fieldId: validationAlert.fieldId })}
                    className="px-3 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold transition-all shadow-md active:scale-95 cursor-pointer"
                  >
                    تصحيح الحقل الآن
                  </button>
                  <button
                    onClick={() => setValidationAlert(null)}
                    className="p-1 rounded-lg hover:bg-rose-800/60 text-rose-300 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            <div className="w-full flex justify-center items-start">
              <InteractiveDocumentCanvas
                page={activePage}
                data={data}
                onChange={handleUpdate}
                onOpenCropper={(binding, title, mode) => {
                  const img = getValueByPath(data, binding);
                  const validImg = (typeof img === "string" && img.trim().length > 0) ? img : undefined;
                  const chosenMode = mode || (
                    binding.includes("birth_cert") || title.includes("شهادة")
                      ? "certificate"
                      : "id_card"
                  );
                  setCropperModal({
                    isOpen: true,
                    binding,
                    title: `استوديو معالجة وتدوير (${title})`,
                    image: validImg,
                    defaultMode: chosenMode
                  });
                }}
                onOpenHusbandCropper={() => {
                  setCropperModal({
                    isOpen: true,
                    binding: "husband_id_image",
                    title: "استوديو معالجة بطاقة الزوج (الوجه)",
                    image: data.husband_id_image,
                    defaultMode: "id_card"
                  });
                }}
                onOpenWifeCropper={() => {
                  setCropperModal({
                    isOpen: true,
                    binding: "wife_id_image",
                    title: "استوديو معالجة بطاقة الزوجة (الوجه)",
                    image: data.wife_id_image,
                    defaultMode: "id_card"
                  });
                }}
                scale={scale}
                layout={layout}
                highlightedFieldId={highlightedFieldId}
                lockedChurchName={lockedChurchName}
                onDeletePage={(idx) => handleDeleteExtraPage(idx)}
              />
            </div>
          </main>
        </div>
      </div>

      {/* ================================================================ */}
      {/* 5. MICROSOFT OFFICE DESKTOP STATUS BAR (Full-width bottom bar)    */}
      {/* ================================================================ */}
      <footer className="h-9 shrink-0 w-full bg-slate-900/95 border-t border-slate-800 px-4 flex items-center justify-between text-xs select-none z-30 backdrop-blur-md">
        {/* Right (RTL): Page Counter & Saving Status */}
        <div className="flex items-center gap-3 text-[11px] text-slate-300 font-medium whitespace-nowrap shrink-0">
          <div className="flex items-center gap-1.5 bg-slate-950/80 px-2.5 py-1 rounded border border-slate-800 font-mono">
            <span className="text-slate-500">الصفحة:</span>
            <span className="font-bold text-amber-400">{activePage}</span>
            <span className="text-slate-600">/</span>
            <span className="text-slate-400">{pages.length}</span>
          </div>

          <div className="h-3.5 w-px bg-slate-800 hidden xl:block" />
          <span className="hidden xl:inline text-slate-400">طباعة رسمية 300 DPI</span>

          <div className="h-3.5 w-px bg-slate-800 hidden md:block" />
          <div className="hidden md:flex items-center gap-1.5 text-slate-300 font-mono text-[10px] bg-slate-950/60 px-2 py-0.5 rounded border border-slate-800" title="مزامنة الحفظ التلقائي الفوري المستمر">
            <span className={`w-2 h-2 rounded-full transition-colors ${hasUnsavedChanges ? "bg-amber-400 animate-pulse" : "bg-emerald-400"}`} />
            <span>{saveStatus}</span>
          </div>
        </div>

        {/* Center: Page Stepper Buttons with Home Shortcut */}
        <div className="flex items-center gap-1 whitespace-nowrap shrink-0">
          <button
            type="button"
            onClick={() => setActivePage(1)}
            className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-amber-400 hover:text-amber-300 transition-colors text-[11px] cursor-pointer whitespace-nowrap"
            title="العودة للصفحة الرئيسية (الصفحة 1)"
          >
            <Home className="w-3 h-3" />
            <span className="hidden sm:inline font-bold">الرئيسية</span>
          </button>

          <div className="h-3 w-px bg-slate-700 mx-0.5" />

          <button
            type="button"
            disabled={activePage <= 1}
            onClick={() => setActivePage((p) => Math.max(1, p - 1))}
            className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-30 transition-colors text-[11px] cursor-pointer whitespace-nowrap"
            title="الصفحة السابقة"
          >
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">السابقة</span>
          </button>

          <span className="text-[11px] font-mono text-slate-400 px-2 font-bold max-w-[160px] truncate hidden xl:inline">
            {pages[activePage - 1]?.title}
          </span>

          <button
            type="button"
            disabled={activePage >= pages.length}
            onClick={() => setActivePage((p) => Math.min(pages.length, p + 1))}
            className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-30 transition-colors text-[11px] cursor-pointer whitespace-nowrap"
            title="الصفحة التالية"
          >
            <span className="hidden sm:inline">التالية</span>
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Left (RTL): Office Zoom Slider & View Presets */}
        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
          <div className="flex items-center gap-1 bg-slate-950/70 p-0.5 rounded border border-slate-800">
            <button
              type="button"
              onClick={() => setScale((s) => s - 0.1)}
              disabled={scale <= ZOOM_MIN}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-default"
              title="تصغير (Ctrl -)"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setScale(1)}
              className="font-mono text-[11px] text-amber-400 w-11 text-center font-bold rounded hover:bg-slate-800 cursor-pointer"
              title="العودة إلى 100% (Ctrl 0) — يمكنك أيضاً التكبير بـ Ctrl + عجلة الماوس"
            >
              {Math.round(scale * 100)}%
            </button>

            <button
              type="button"
              onClick={() => setScale((s) => s + 0.1)}
              disabled={scale >= ZOOM_MAX}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-default"
              title="تكبير (Ctrl +)"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="h-3.5 w-px bg-slate-800 hidden lg:block" />

          <div className="hidden lg:flex items-center gap-1">
            <button
              type="button"
              onClick={fitPageToWidth}
              className="px-2 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer text-slate-400 hover:text-white hover:bg-slate-800"
              title="ملاءمة الصفحة لعرض مساحة العمل"
            >
              ملاءمة العرض
            </button>

            <button
              type="button"
              onClick={() => setScale(1.0)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer ${Math.abs(scale - 1.0) < 0.05
                ? "bg-amber-500 text-slate-950 font-bold"
                : "text-slate-400 hover:text-white hover:bg-slate-800"
                }`}
              title="الحجم الطبيعي 100%"
            >
              100%
            </button>

            <button
              type="button"
              onClick={() => setScale(1.15)}
              className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer ${Math.abs(scale - 1.15) < 0.05
                ? "bg-amber-500 text-slate-950 font-bold"
                : "text-slate-400 hover:text-white hover:bg-slate-800"
                }`}
              title="عرض مريح للقراءة والكتابة"
            >
              عرض مريح
            </button>
          </div>
        </div>
      </footer>

      {/* ==================================================================== */}
      {/* 3. DYNAMIC CROPPER MODAL (Cards & Certificates)                      */}
      {/* ==================================================================== */}
      <React.Suspense fallback={null}>
        {cropperModal.isOpen && (
          <ImageCropperModal
            isOpen={cropperModal.isOpen}
            title={cropperModal.title}
            initialImage={cropperModal.image}
            defaultMode={cropperModal.defaultMode}
            onClose={() => setCropperModal({ isOpen: false, binding: "", title: "", image: undefined, defaultMode: "id_card" })}
            onSave={(croppedBase64) => {
              if (cropperModal.binding) {
                const updated = setValueByPath(data, cropperModal.binding, croppedBase64);
                setData(updated);
                safeSaveToLocalStorage(updated);
                const isCert = cropperModal.defaultMode === "certificate" || cropperModal.binding.includes("birth_cert");
                showToast(isCert ? "تم حفظ واقتصاص صورة شهادة الميلاد بنجاح!" : "تم حفظ واقتصاص صورة البطاقة بنجاح!");
              }
              setCropperModal({ isOpen: false, binding: "", title: "", image: undefined, defaultMode: "id_card" });
            }}
          />
        )}

        {/* 4. ABOUT & LICENSE MODAL */}
        {showAboutModal && (
          <AboutModal
            isOpen={showAboutModal}
            onClose={() => setShowAboutModal(false)}
            clientName={licensedClientName}
            onOpenActivation={() => setShowActivationModal(true)}
            onOpenUpdateModal={(info) => setActiveUpdateInfo(info)}
          />
        )}

        {/* 5. IN-APP AUTO-UPDATE NOTIFICATION MODAL */}
        {activeUpdateInfo && (
          <UpdateNotificationModal
            updateInfo={activeUpdateInfo}
            onClose={() => setActiveUpdateInfo(null)}
          />
        )}

        {/* Re-activation overlay if requested by user while licensed */}
        {showActivationModal && isLicensed && (
          <ActivationModal
            isOpen={true}
            reason={licenseReason}
            onActivated={(clientName) => {
              setIsLicensed(true);
              isLicensedRef.current = true;
              setLicensedClientName(clientName);
              setShowActivationModal(false);
              showToast(`تم تحديث ترخيص البرنامج بنجاح (${clientName})!`, "success");
            }}
          />
        )}

        {/* 6. RECENT CASES / CASE LIBRARY DRAWER MODAL */}
        {showRecentCasesModal && (
          <RecentCasesModal
            isOpen={showRecentCasesModal}
            onClose={() => setShowRecentCasesModal(false)}
            onSelectCase={handleSelectRecentCase}
            onOpenBatchWithCases={handleOpenBatchWithCases}
            currentCaseId={currentCaseId}
          />
        )}

        {/* 7. BATCH EXPORT & MERGE MODAL */}
        {showBatchExportModal && (
          <BatchExportModal
            isOpen={showBatchExportModal}
            onClose={() => {
              setShowBatchExportModal(false);
              setBatchInitialCases([]);
            }}
            initialCases={batchInitialCases}
            onToast={showToast}
          />
        )}

        {/* 8. AUTO-RECOVERY UNEXPECTED EXIT RESTORATION MODAL */}
        {showRecoveryModal && (
          <AutoRecoveryModal
            isOpen={showRecoveryModal}
            draft={recoveryDraft}
            onRestore={handleRestoreRecoveryDraft}
            onDiscard={handleDiscardRecoveryDraft}
          />
        )}

        {/* In-app confirmation dialog */}
        {confirmState && (
          <ConfirmDialog
            {...confirmState}
            onResult={(ok) => {
              confirmState.resolve(ok);
              setConfirmState(null);
            }}
          />
        )}

        {/* 9. EXPORT PDF HIGH-PERFORMANCE PROGRESS & LOADING MODAL */}
        {exportModalState.isOpen && (
          <ExportProgressModal
            isOpen={exportModalState.isOpen}
            isGenerating={exportModalState.isGenerating}
            isSuccess={exportModalState.isSuccess}
            caseName={exportModalState.caseName}
            outputPath={exportModalState.outputPath}
            errorMessage={exportModalState.errorMessage}
            elapsedMs={exportModalState.elapsedMs}
            fileSizeBytes={exportModalState.fileSizeBytes}
            onClose={() => setExportModalState((prev) => ({ ...prev, isOpen: false }))}
          />
        )}
      </React.Suspense>
    </div>
  );
};

export default App;
