import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SubmitButton } from "@/components/SubmitButton";
import { requestPasswordReset } from "@/lib/password-reset";

export const metadata = { title: "Forgot password · Silverback Metrics" };

async function requestReset(form: FormData) {
  "use server";
  const h = await headers();
  const ip = h.get("cf-connecting-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const appUrl = process.env.APP_URL ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const result = await requestPasswordReset(String(form.get("email") ?? ""), ip, appUrl);
  if (result === "limited") console.warn("password reset rate-limited", ip);
  // Same page for every result, so nobody can use this form to check who has a login.
  redirect("/login/forgot?sent=1");
}

export default async function ForgotPage({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  const { sent } = await searchParams;
  return (
    <main className="auth gut">
      <form action={requestReset}>
        <h1>Silverback <span>Metrics</span></h1>
        {sent ? (
          <>
            <p className="vsub" style={{ margin: 0 }}>
              If that email has a login, a link to choose a new password is on its way. It works for 60 minutes.
              Check your spam folder if you don't see it in a few minutes.
            </p>
            <Link href="/login">Back to sign in</Link>
          </>
        ) : (
          <>
            <p className="vsub" style={{ margin: 0 }}>Enter the email you sign in with and we'll email you a link to choose a new password.</p>
            <label className="field" htmlFor="email">Email<input id="email" name="email" type="email" autoComplete="email" required /></label>
            <SubmitButton className="btn" type="submit">Email me a reset link</SubmitButton>
            <Link href="/login">Back to sign in</Link>
          </>
        )}
      </form>
    </main>
  );
}
