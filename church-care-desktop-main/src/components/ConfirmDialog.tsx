import React, { useEffect, useRef } from "react";
import { AlertTriangle, HelpCircle } from "lucide-react";

export interface ConfirmOptions {
  title: string;
  message?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" styles the confirm button red and focuses Cancel by default. */
  tone?: "danger" | "default";
}

interface ConfirmDialogProps extends ConfirmOptions {
  onResult: (confirmed: boolean) => void;
}

/**
 * In-app replacement for window.confirm(): matches the app's design, reads right-to-left,
 * and works with the keyboard (Esc cancels, Tab cycles between the two buttons).
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel = "تأكيد",
  cancelLabel = "إلغاء",
  tone = "default",
  onResult
}) => {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const isDanger = tone === "danger";
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    // Destructive actions start on the safe choice; others on the main action.
    (isDanger ? cancelRef : confirmRef).current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onResultRef.current(false);
      } else if (e.key === "Tab") {
        // Keep focus inside the dialog
        const buttons = [confirmRef.current, cancelRef.current].filter(Boolean) as HTMLElement[];
        const idx = buttons.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        buttons[(idx + 1) % buttons.length]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      previouslyFocused?.focus?.();
    };
  }, [isDanger]);

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm animate-in fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onResult(false);
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={message ? "confirm-dialog-message" : undefined}
        className={`w-full max-w-md rounded-2xl border bg-slate-900 p-5 shadow-2xl font-['IBM_Plex_Sans_Arabic'] text-white animate-in fade-in zoom-in-95 ${
          isDanger ? "border-rose-500/40" : "border-amber-500/40"
        }`}
      >
        <div className="flex items-start gap-3.5">
          <div
            className={`shrink-0 rounded-xl border p-2.5 ${
              isDanger
                ? "bg-rose-500/15 border-rose-500/30 text-rose-400"
                : "bg-amber-500/15 border-amber-500/30 text-amber-400"
            }`}
          >
            {isDanger ? <AlertTriangle className="w-5 h-5" /> : <HelpCircle className="w-5 h-5" />}
          </div>
          <div className="min-w-0 pt-0.5">
            <h3 id="confirm-dialog-title" className="text-sm font-bold text-white leading-6">
              {title}
            </h3>
            {message && (
              <div id="confirm-dialog-message" className="mt-1.5 text-xs leading-6 text-slate-300">
                {message}
              </div>
            )}
          </div>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={() => onResult(false)}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => onResult(true)}
            className={`px-4 py-2 rounded-xl text-xs font-bold shadow-lg transition-all active:scale-95 cursor-pointer ${
              isDanger
                ? "bg-rose-600 hover:bg-rose-500 text-white shadow-rose-600/20"
                : "bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-amber-500/20"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
