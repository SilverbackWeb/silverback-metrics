"use client";
import { useEffect } from "react";

/** Opens the browser's print dialog (Save as PDF) once the page has loaded. */
export function AutoPrint() {
  useEffect(() => {
    const t = setTimeout(() => window.print(), 400);
    return () => clearTimeout(t);
  }, []);
  return null;
}
