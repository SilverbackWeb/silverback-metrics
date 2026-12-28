import { describe, expect, it } from "vitest";
import { flattenJotform } from "@/lib/jotform";

describe("flattenJotform", () => {
  it("takes the name from a short-text first field and keeps both parts of a split address", () => {
    const out = flattenJotform({
      q3_typeA: "Mike", q4_email6: "m@example.com", q5_phone: { full: "(636) 317-0814" },
      q6_address: "5377 State Hwy N", q7_address: "63304", q8_typeA8: "AC Services", q9_tellUs: "TEST",
    });
    expect(out).toMatchObject({ name: "Mike", address: "5377 State Hwy N, 63304", message: "AC Services", phone: "(636) 317-0814" });
  });

  it("leaves a single long answer as the message", () => {
    expect(flattenJotform({ q3_name: { first: "A", last: "B" }, q6_typeA: "Finish our basement" })).toMatchObject({ first_name: "A", message: "Finish our basement" });
  });
});
