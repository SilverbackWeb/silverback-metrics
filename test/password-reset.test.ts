/** Forgot password: hashed single-use tokens, expiry, rate limits, no account enumeration, session sign-out. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { makeTestDb } from "./pgdb";

process.env.AUTH_SECRET = "test-secret-at-least-16";
const holder: { db: Awaited<ReturnType<typeof makeTestDb>> | null; token: string | null } = { db: null, token: null };
vi.mock("@/db", async () => ({ schema: await import("@/db/schema"), db: new Proxy({}, { get: (_t, p) => Reflect.get(holder.db!, p, holder.db) }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (n === "sbm_session" && holder.token ? { value: holder.token } : undefined), set: () => {}, delete: () => {} }),
  headers: async () => new Headers({ host: "metrics.test" }),
}));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));

import { checkResetToken, hashToken, requestPasswordReset, resetPassword } from "@/lib/password-reset";
import { verifyPassword } from "@/lib/password";

let userId: string;
const sent: { to: string; text: string }[] = [];

beforeAll(async () => {
  const db = (holder.db = await makeTestDb());
  const [u] = await db.insert(schema.users).values({ email: "Kirsten@Example.com", name: "Kirsten Smith" }).returning();
  userId = u.id;
});

function stubResend() {
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: RequestInit) => {
    const b = JSON.parse(init.body as string);
    sent.push({ to: b.to[0], text: b.text });
    return new Response("{}", { status: 200 });
  }));
}
const tokenFrom = (text: string) => decodeURIComponent(/token=([^\s&]+)/.exec(text)![1]);

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("forgot password", () => {
  it("emails a link to a known user (any case) and stores only the hash", async () => {
    stubResend();
    expect(await requestPasswordReset("  kirsten@example.COM ", "1.1.1.1", "https://app.test/")).toBe("sent");
    const m = sent.at(-1)!;
    expect(m.to).toBe("Kirsten@Example.com");
    expect(m.text).toContain("Hi Kirsten,");
    expect(m.text).toContain("https://app.test/login/reset?token=");
    const token = tokenFrom(m.text);
    const rows = await holder.db!.select().from(schema.passwordResets).where(eq(schema.passwordResets.userId, userId));
    expect(rows.map((r) => r.tokenHash)).toContain(await hashToken(token));
    expect(rows.map((r) => r.tokenHash)).not.toContain(token);
    expect(await checkResetToken(token)).toBe("Kirsten@Example.com");
  });

  it("sends nothing for an unknown email", async () => {
    stubResend();
    const before = sent.length;
    expect(await requestPasswordReset("nobody@example.com", "1.1.1.1", "https://app.test")).toBe("unknown");
    expect(sent.length).toBe(before);
  });

  it("rejects short or mismatched passwords without using the token", async () => {
    stubResend();
    await requestPasswordReset("kirsten@example.com", "2.2.2.2", "https://app.test");
    const token = tokenFrom(sent.at(-1)!.text);
    expect(await resetPassword(token, "short", "short")).toEqual({ ok: false, error: "short" });
    expect(await resetPassword(token, "long-enough-1", "long-enough-2")).toEqual({ ok: false, error: "mismatch" });
    expect(await checkResetToken(token)).not.toBeNull();
  });

  it("resets once, cancels other links, and signs out older sessions", async () => {
    stubResend();
    const { signSession } = await import("@/lib/session");
    const { currentUser } = await import("@/lib/access");
    holder.token = await signSession({ userId, name: "Kirsten", agency: false });
    expect((await currentUser())?.id).toBe(userId);
    // The link from the test above is still open.
    const older = tokenFrom(sent.at(-1)!.text);
    await new Promise((r) => setTimeout(r, 1100));
    expect(await resetPassword(older, "new-password-1", "new-password-1")).toEqual({ ok: true, userId });
    const [u] = await holder.db!.select().from(schema.users).where(eq(schema.users.id, userId));
    expect(await verifyPassword("new-password-1", u.passwordHash)).toBe(true);
    expect(await resetPassword(older, "again-password", "again-password")).toEqual({ ok: false, error: "invalid" });
    expect(await checkResetToken(older)).toBeNull();
    const open = await holder.db!.select().from(schema.passwordResets).where(eq(schema.passwordResets.userId, userId));
    expect(open.every((r) => r.usedAt)).toBe(true);
    expect(await currentUser()).toBeNull(); // the session signed before the reset no longer works
    await new Promise((r) => setTimeout(r, 1100));
    holder.token = await signSession({ userId, name: "Kirsten", agency: false });
    expect((await currentUser())?.id).toBe(userId);
  });

  it("rejects expired and made-up links", async () => {
    expect(await resetPassword("made-up", "new-password-1", "new-password-1")).toEqual({ ok: false, error: "invalid" });
    await holder.db!.insert(schema.passwordResets).values({ userId, tokenHash: await hashToken("old-one"), expiresAt: new Date(Date.now() - 1000) });
    expect(await checkResetToken("old-one")).toBeNull();
    expect(await resetPassword("old-one", "new-password-1", "new-password-1")).toEqual({ ok: false, error: "invalid" });
  });

  it("limits emails per user and requests per IP", async () => {
    stubResend();
    // Kirsten already has 3 links this hour (2 emailed above, 1 inserted), so no more emails.
    const before = sent.length;
    expect(await requestPasswordReset("kirsten@example.com", "3.3.3.3", "https://app.test")).toBe("limited");
    expect(sent.length).toBe(before);
    for (let i = 0; i < 8; i++) await requestPasswordReset(`x${i}@example.com`, "9.9.9.9", "https://app.test");
    expect(await requestPasswordReset("y@example.com", "9.9.9.9", "https://app.test")).toBe("unknown");
    expect(await requestPasswordReset("z@example.com", "9.9.9.9", "https://app.test")).toBe("unknown");
    expect(await requestPasswordReset("kirsten@example.com", "9.9.9.9", "https://app.test")).toBe("limited");
  });

  it("pages render: login link, forgot form, expired link", async () => {
    const login = renderToString(await (await import("@/app/login/page")).default({ searchParams: Promise.resolve({}) }));
    expect(login).toContain('href="/login/forgot"');
    const forgot = renderToString(await (await import("@/app/login/forgot/page")).default({ searchParams: Promise.resolve({}) }));
    expect(forgot).toContain("Email me a reset link");
    const sentPage = renderToString(await (await import("@/app/login/forgot/page")).default({ searchParams: Promise.resolve({ sent: "1" }) }));
    expect(sentPage).toContain("If that email has a login");
    const bad = renderToString(await (await import("@/app/login/reset/page")).default({ searchParams: Promise.resolve({ token: "nope" }) }));
    expect(bad).toContain("expired or was already used");
  });
});
