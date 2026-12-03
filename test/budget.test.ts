import { describe, expect, it } from "vitest";
import { amountsIn, budgetOf, budgetUnder } from "@/lib/budget";

describe("budget answers", () => {
  it("finds the budget question in Google Ads answers or form fields", () => {
    expect(budgetOf({ answers: { "Zip code": "63385", "What is your estimated project budget?": "$40k-$60k" } })).toBe("$40k-$60k");
    expect(budgetOf({ fields: [{ id: "name", label: "Name", value: "A" }, { id: "field_3", label: "Budget", value: "Under $40k" }] })).toBe("Under $40k");
    expect(budgetOf({ answers: { City: "x" } })).toBeNull();
    expect(budgetOf(null)).toBeNull();
  });

  it("reads amounts and tells which budgets are under a line", () => {
    expect(amountsIn("$40k-$60k")).toEqual([40000, 60000]);
    expect(amountsIn("Under $40,000")).toEqual([40000]);
    expect(budgetUnder("Under $40k", 40000)).toBe(true);
    expect(budgetUnder("$20k - $35k", 40000)).toBe(true);
    expect(budgetUnder("$40k-$60k", 40000)).toBe(false);
    expect(budgetUnder("$100k+", 40000)).toBe(false);
    expect(budgetUnder("Not sure yet", 40000)).toBe(false);
    expect(budgetUnder(null, 40000)).toBe(false);
  });
});
