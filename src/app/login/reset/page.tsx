import Link from "next/link";
import { redirect } from "next/navigation";
import { SubmitButton } from "@/components/SubmitButton";
import { checkResetToken, MIN_PASSWORD_LENGTH, resetPassword } from "@/lib/password-reset";

// no-referrer: the token in this page's URL must never leak to another site.
export const metadata = { title: "Choose a new password · Silverback Metrics", referrer: "no-referrer" as const };

async function setNewPassword(form: FormData) {
  "use server";
  const token = String(form.get("token") ?? "");
  const r = await resetPassword(token, String(form.get("password") ?? ""), String(form.get("confirm") ?? ""));
  if (!r.ok) redirect(`/login/reset?token=${encodeURIComponent(token)}&e=${r.error}`);
  redirect("/login?reset=1");
}

const ERRORS: Record<string, string> = {
  short: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  mismatch: "Those two passwords don't match. Type the same one in both boxes.",
};

export default async function ResetPage({ searchParams }: { searchParams: Promise<{ token?: string; e?: string }> }) {
  const { token = "", e } = await searchParams;
  const email = await checkResetToken(token);
  return (
    <main className="auth gut">
      <form action={setNewPassword}>
        <h1>Silverback <span>Metrics</span></h1>
        {email ? (
          <>
            <p className="vsub" style={{ margin: 0 }}>Choose a new password for {email}.</p>
            {e && ERRORS[e] && <p className="err">{ERRORS[e]}</p>}
            <input type="hidden" name="token" value={token} />
            <input type="email" name="email" value={email} autoComplete="username" readOnly hidden />
            <label className="field" htmlFor="password">New password
              <input id="password" name="password" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required />
            </label>
            <label className="field" htmlFor="confirm">Type it again
              <input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required />
            </label>
            <SubmitButton className="btn" type="submit">Save new password</SubmitButton>
          </>
        ) : (
          <>
            <p className="err">This reset link has expired or was already used.</p>
            <Link href="/login/forgot">Send a new link</Link>
            <Link href="/login">Back to sign in</Link>
          </>
        )}
      </form>
    </main>
  );
}
