"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ConvertResult } from "@/lib/margin/import/convert";
import { PLAYS, SKUS } from "@/lib/margin/examples";
import { isPlayList, isSku } from "@/lib/margin/catalog";

const storageKey = "proya.margin.dataset.v1";
const DataContext = createContext<{
  imported: ConvertResult | null;
  applyImport: (data: ConvertResult | null) => void;
} | null>(null);

export function MarginDataProvider({ children }: { children: ReactNode }) {
  const [imported, setImported] = useState<ConvertResult | null>(null);
  useEffect(() => {
    try {
      const data = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (data?.skus?.length && Array.isArray(data.skus) && data.skus.every(isSku) && isPlayList(data.plays) && Array.isArray(data.warnings) && data.warnings.every((w: unknown) => typeof w === "string")) {
        setImported(data);
      }
    } catch { /* A fresh tab can always use the built-in examples. */ }
  }, []);

  function applyImport(data: ConvertResult | null) {
    setImported(data);
    try {
      if (data) sessionStorage.setItem(storageKey, JSON.stringify(data));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The imported dataset remains available while navigating the app. */ }
  }
  return <DataContext.Provider value={{ imported, applyImport }}>{children}</DataContext.Provider>;
}

export function useMarginData() {
  const context = useContext(DataContext);
  if (!context) throw new Error("MarginDataProvider is required");
  return { ...context, skus: context.imported?.skus ?? SKUS, plays: context.imported?.plays ?? PLAYS };
}
