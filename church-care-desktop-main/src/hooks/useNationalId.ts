import { useMemo } from "react";
import { validate, sanitize, parse, type NationalIdAnalysis } from "egypt-natid";

export interface NationalIdInfo {
  isValid: boolean;
  cleanId: string;
  errorMessage?: string;
  birthDate?: string;
  age?: number;
  gender?: "ذكر" | "أنثى";
  governorate?: string;
  region?: string;
  isAdult?: boolean;
  analysis?: NationalIdAnalysis | null;
}

const nationalIdCache = new Map<string, NationalIdInfo>();
const MAX_NID_CACHE = 250;

const LEGACY_GOVERNORATES: Record<string, { nameEn: string; nameAr: string; region: string }> = {
  // Former 6th of October Governorate (2008–2011), still present on real birth certificates/IDs
  "06": { nameEn: "6th of October", nameAr: "6 أكتوبر", region: "Cairo" }
};

function parseLegacyGovernorateNationalId(cleanId: string): NationalIdInfo | null {
  if (!/^\d{14}$/.test(cleanId)) return null;
  const govCode = cleanId.slice(7, 9);
  const gov = LEGACY_GOVERNORATES[govCode];
  if (!gov) return null;

  const centuryDigit = Number(cleanId[0]);
  if (centuryDigit !== 2 && centuryDigit !== 3) return null;

  const year = Number(cleanId.slice(1, 3));
  const month = Number(cleanId.slice(3, 5));
  const day = Number(cleanId.slice(5, 7));
  const fullYear = (centuryDigit === 2 ? 1900 : 2000) + year;

  if (month < 1 || month > 12) return null;
  const birthDateObj = new Date(fullYear, month - 1, day);
  if (
    birthDateObj.getFullYear() !== fullYear ||
    birthDateObj.getMonth() !== month - 1 ||
    birthDateObj.getDate() !== day
  ) {
    return null;
  }
  const today = new Date();
  if (birthDateObj > today) return null;

  const multipliers = [2, 7, 6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    sum += Number(cleanId[i]) * multipliers[i];
  }
  const expectedCheckDigit = Math.abs(11 - (sum % 11)) % 10;
  if (Number(cleanId[13]) !== expectedCheckDigit) return null;

  let age = today.getFullYear() - fullYear;
  const m = today.getMonth() - (month - 1);
  if (m < 0 || (m === 0 && today.getDate() < day)) {
    age--;
  }

  return {
    isValid: true,
    cleanId,
    birthDate: `${fullYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    age,
    gender: Number(cleanId[12]) % 2 === 0 ? "أنثى" : "ذكر",
    governorate: gov.nameAr,
    region: gov.region,
    isAdult: age >= 18
  };
}

export function parseEgyptianNationalId(id: string | number | undefined | null): NationalIdInfo {
  const raw = String(id ?? "");
  if (!raw.trim()) {
    return { isValid: false, cleanId: "" };
  }

  const cached = nationalIdCache.get(raw);
  if (cached) {
    return cached;
  }

  const cleanId = sanitize(raw);

  const cacheAndReturn = (info: NationalIdInfo): NationalIdInfo => {
    if (nationalIdCache.size >= MAX_NID_CACHE) {
      const first = nationalIdCache.keys().next().value;
      if (first) nationalIdCache.delete(first);
    }
    nationalIdCache.set(raw, info);
    return info;
  };

  if (!cleanId) {
    return cacheAndReturn({ isValid: false, cleanId: "" });
  }

  if (cleanId.length < 14) {
    return cacheAndReturn({
      isValid: false,
      cleanId,
      errorMessage: `الرقم القومي غير مكتمل (${cleanId.length} من 14 رقماً)`
    });
  }

  if (cleanId.length > 14) {
    return cacheAndReturn({
      isValid: false,
      cleanId,
      errorMessage: `الرقم القومي يجب أن يتكون من 14 رقماً فقط (${cleanId.length} رقماً)`
    });
  }

  const valid = validate(cleanId);
  if (!valid) {
    const legacyInfo = parseLegacyGovernorateNationalId(cleanId);
    if (legacyInfo) {
      return cacheAndReturn(legacyInfo);
    }
    return cacheAndReturn({
      isValid: false,
      cleanId,
      errorMessage: "الرقم القومي غير صحيح (فشل فحص المطابقة Mod-11 أو تاريخ الميلاد أو كود المحافظة)"
    });
  }

  try {
    const analysis = parse(cleanId);
    return cacheAndReturn({
      isValid: true,
      cleanId,
      birthDate: `${analysis.birthYear}-${String(analysis.birthMonth).padStart(2, "0")}-${String(analysis.birthDay).padStart(2, "0")}`,
      age: analysis.age,
      gender: analysis.gender.toLowerCase() === "female" ? "أنثى" : "ذكر",
      governorate: analysis.governorate?.nameAr || "غير محدد",
      region: analysis.region,
      isAdult: analysis.isAdult,
      analysis
    });
  } catch {
    return cacheAndReturn({
      isValid: false,
      cleanId,
      errorMessage: "تعذر تحليل بيانات الرقم القومي"
    });
  }
}

export function useNationalId(nationalId: string): NationalIdInfo {
  return useMemo(() => parseEgyptianNationalId(nationalId), [nationalId]);
}

