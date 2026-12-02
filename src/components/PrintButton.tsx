"use client";
export function PrintButton() {
  return <button className="btn" type="button" onClick={() => window.print()}>Print or save as PDF</button>;
}
