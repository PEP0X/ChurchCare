import { useState, useCallback } from "react";
import { CaseStudyData } from "../types/schema";
import { DocumentLayout } from "../types/layout";

export interface GeneratePdfResult {
  status: "success" | "error";
  outputPath?: string;
  pages?: number;
  sizeBytes?: number;
  elapsedMs?: number;
  errorMessage?: string;
}

export function useSidecar() {
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [lastResult, setLastResult] = useState<GeneratePdfResult | null>(null);

  const generatePdf = useCallback(
    async (
      data: CaseStudyData,
      outputPath: string,
      templatePath?: string,
      layout?: DocumentLayout
    ): Promise<GeneratePdfResult> => {
      setIsGenerating(true);
      setLastResult(null);

      try {
        const isTauri =
          typeof window !== "undefined" &&
          ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

        if (isTauri) {
          const payload = {
            jsonrpc: "2.0",
            id: Date.now(),
            method: "generate_pdf",
            params: {
              output_path: outputPath,
              template_path: templatePath,
              data,
              layout,
              husband_id_image: data.husband_id_image,
              husband_id_back_image: data.husband_id_back_image,
              wife_id_image: data.wife_id_image,
              wife_id_back_image: data.wife_id_back_image
            }
          };

          const { invoke } = await import("@tauri-apps/api/core");
          const responseStr = await invoke<string>("generate_pdf_engine", {
            payload: JSON.stringify(payload)
          });

          const res = JSON.parse(responseStr);
          const isSuccess = res.status === "success" || res.result?.status === "success";

          if (isSuccess) {
            const outPath =
              res.result?.output_path ||
              res.result?.file_path ||
              res.output_path ||
              res.file_path ||
              outputPath;
            const pagesCount = res.result?.pages || res.pages || 6;
            const size =
              res.result?.size_bytes ||
              res.result?.file_size_bytes ||
              res.size_bytes ||
              res.file_size_bytes;
            const elapsedMs = res.result?.elapsed_ms ?? res.elapsed_ms;

            const result: GeneratePdfResult = {
              status: "success",
              outputPath: outPath,
              pages: pagesCount,
              sizeBytes: size,
              elapsedMs
            };
            setLastResult(result);
            setIsGenerating(false);
            return result;
          }

          if (res.error) {
            const errResult: GeneratePdfResult = {
              status: "error",
              errorMessage: res.error.message || "حدث خطأ في محرك الطباعة"
            };
            setLastResult(errResult);
            setIsGenerating(false);
            return errResult;
          }

          throw new Error("تنسيق استجابة غير صالح من المحرك");
        } else {
          // Pure Browser Preview Mode (Non-Tauri): trigger native print
          window.print();
          const result: GeneratePdfResult = {
            status: "success",
            outputPath: "Browser Print Preview",
            pages: 6
          };
          setLastResult(result);
          setIsGenerating(false);
          return result;
        }
      } catch (err: any) {
        const errResult: GeneratePdfResult = {
          status: "error",
          errorMessage: err?.message || String(err) || "حدث خطأ غير متوقع أثناء توليد PDF"
        };
        setLastResult(errResult);
        setIsGenerating(false);
        return errResult;
      }
    },
    []
  );

  return {
    generatePdf,
    isGenerating,
    lastResult
  };
}
