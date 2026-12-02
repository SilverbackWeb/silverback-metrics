/**
 * "Forgot password" flow.
 *
 *  1. requestPasswordReset(email, ip): if the email belongs to a user, email them a link with a
 *     random token. Only the token's SHA-256 hash is stored. The caller shows the same message
 *     whether or not the email exists, and the email is sent in the background so the response
 *     time doesn't give it away either.
 *  2. checkResetToken(token): is the link still good (exists, unused, not expired)?
 *  3. resetPassword(token, password): uses the token up (atomically, so it works once), sets the
 *     new password, cancels the user's other open links and signs out their other sessions.
 *
 * Limits: links last 60 minutes; at most 3 emails per user and 10 requests per IP per hour.
 */
import { and, count, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { hashPassword, randomToken } from "./password";

export const RESET_TTL_MIN = 60;
export const MAX_PER_USER_PER_HOUR = 3;
export const MAX_PER_IP_PER_HOUR = 10;
export const MIN_PASSWORD_LENGTH = 8;

export async function hashToken(token: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function buildResetEmail(name: string | null, link: string) {
  const hi = name ? `Hi ${name.split(" ")[0]},` : "Hi,";
  const subject = "Reset your Silverback Metrics password";
  const text = [
    hi, "",
    "Someone (hopefully you) asked to reset the password for your Silverback Metrics login.",
    `Use this link within ${RESET_TTL_MIN} minutes to choose a new password. It works once.`, "",
    link, "",
    "If you didn't ask for this, you can ignore this email. Your password won't change.",
  ].join("\n");
  const html = `<div style="font-family:-apple-system,Segoe UI,Arial,sans-serif;font-size:14px;color:#1a1a1a;max-width:560px">
<p>${esc(hi)}</p>
<p>Someone (hopefully you) asked to reset the password for your Silverback Metrics login. Use the button below within ${RESET_TTL_MIN} minutes to choose a new password. It works once.</p>
<p style="margin:22px 0"><a href="${esc(link)}" style="background:#1a1a1a;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Choose a new password</a></p>
<p style="color:#666;font-size:12px;word-break:break-all">Or paste this into your browser: ${esc(link)}</p>
<p style="color:#888;font-size:12px">If you didn't ask for this, you can ignore this email. Your password won't change.</p></div>`;
  return { subject, text, html };
}

async function sendEmail(to: string, msg: { subject: string; text: string; html: string }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.error("password reset: RESEND_API_KEY is not set"); return; }
  const from = process.env.ALERT_FROM || "Silverback Metrics <alerts@silverbackweb.com>";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [to], ...msg }),
  });
  if (!res.ok) console.error("password reset email failed", res.status, await res.text().catch(() => ""));
}

/** Run work after the response on Workers (waitUntil); elsewhere (tests, dev) just wait for it. */
async function inBackground(work: Promise<unknown>) {
  const guarded = work.catch((e) => console.error("password reset email failed", e));
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    getCloudflareContext().ctx.waitUntil(guarded);
    return;
  } catch { /* not on Workers */ }
  await guarded;
}

export type RequestResult = "sent" | "unknown" | "limited";

/** The caller must show the same message for every result. The result is only for tests and logs. */
export async function requestPasswordReset(rawEmail: string, ip: string | null, appUrl: string): Promise<RequestResult> {
  const email = rawEmail.trim().toLowerCase();
  const now = Date.now();
  const hourAgo = new Date(now - 60 * 60 * 1000);
  await db.delete(schema.passwordResets).where(lt(schema.passwordResets.createdAt, new Date(now - 24 * 60 * 60 * 1000)));

  if (ip) {
    const [r] = await db.select({ n: count() }).from(schema.passwordResets)
      .where(and(eq(schema.passwordResets.ip, ip), gt(schema.passwordResets.createdAt, hourAgo)));
    if (r.n >= MAX_PER_IP_PER_HOUR) return "limited";
  }

  const [u] = email
    ? await db.select().from(schema.users).where(eq(sql`lower(${schema.users.email})`, email)).limit(1)
    : [];
  const expiresAt = new Date(now + RESET_TTL_MIN * 60 * 1000);
  if (!u) {
    await db.insert(schema.passwordResets).values({ ip, expiresAt });
    return "unknown";
  }

  const [r] = await db.select({ n: count() }).from(schema.passwordResets)
    .where(and(eq(schema.passwordResets.userId, u.id), gt(schema.passwordResets.createdAt, hourAgo)));
  if (r.n >= MAX_PER_USER_PER_HOUR) return "limited";

  const token = randomToken(32);
  await db.insert(schema.passwordResets).values({ userId: u.id, tokenHash: await hashToken(token), ip, expiresAt });
  const link = `${appUrl.replace(/\/$/, "")}/login/reset?token=${encodeURIComponent(token)}`;
  await inBackground(sendEmail(u.email, buildResetEmail(u.name, link)));
  return "sent";
}

function openToken(hash: string) {
  return and(eq(schema.passwordResets.tokenHash, hash), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, new Date()));
}

/** The email address the link is for, or null when the link is unknown, used or expired. */
export async function checkResetToken(token: string): Promise<string | null> {
  if (!token) return null;
  const [r] = await db.select({ email: schema.users.email }).from(schema.passwordResets)
    .innerJoin(schema.users, eq(schema.users.id, schema.passwordResets.userId))
    .where(openToken(await hashToken(token))).limit(1);
  return r?.email ?? null;
}

export type ResetResult = { ok: true; userId: string } | { ok: false; error: "short" | "mismatch" | "invalid" };

export async function resetPassword(token: string, password: string, confirm: string): Promise<ResetResult> {
  if (password.length < MIN_PASSWORD_LENGTH) return { ok: false, error: "short" };
  if (password !== confirm) return { ok: false, error: "mismatch" };
  if (!token) return { ok: false, error: "invalid" };
  const now = new Date();
  // One UPDATE claims the token, so two clicks at once can't both use it.
  const [claimed] = await db.update(schema.passwordResets).set({ usedAt: now })
    .where(openToken(await hashToken(token)))
    .returning({ userId: schema.passwordResets.userId });
  if (!claimed?.userId) return { ok: false, error: "invalid" };
  await db.update(schema.users).set({ passwordHash: await hashPassword(password), passwordChangedAt: now })
    .where(eq(schema.users.id, claimed.userId));
  // Any other links still sitting in their inbox stop working too.
  await db.update(schema.passwordResets).set({ usedAt: now })
    .where(and(eq(schema.passwordResets.userId, claimed.userId), isNull(schema.passwordResets.usedAt)));
  return { ok: true, userId: claimed.userId };
}
