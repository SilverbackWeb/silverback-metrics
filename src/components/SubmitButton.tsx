"use client";
import { useEffect, useRef, useState, type ButtonHTMLAttributes } from "react";
import { useFormStatus } from "react-dom";

/**
 * A submit button that shows a spinner and stops double clicks while its form is working.
 * Only the button that was clicked spins; the others in the same form are just disabled.
 */
export function SubmitButton({ children, className, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { pending } = useFormStatus();
  const ref = useRef<HTMLButtonElement>(null);
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState(false);
  const wasPending = useRef(false);

  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const onSubmit = (e: SubmitEvent) => {
      if (e.defaultPrevented) return;
      const isMine = e.submitter === ref.current;
      // Wait a tick before disabling: React builds the form's data right after this event,
      // and a disabled button's name/value (like a status button's) is left out of it.
      setTimeout(() => { setMine(isMine); setBusy(true); }, 0);
    };
    // Coming back with the browser's back button can restore a page mid-submit.
    const onShow = () => { setMine(false); setBusy(false); };
    form.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onShow);
    return () => { form.removeEventListener("submit", onSubmit); window.removeEventListener("pageshow", onShow); };
  }, []);

  useEffect(() => {
    if (wasPending.current && !pending) { setMine(false); setBusy(false); }
    wasPending.current = pending;
  }, [pending]);

  const working = busy || pending;
  return (
    <button ref={ref} type="submit" {...rest} className={[className, mine && working ? "is-busy" : ""].filter(Boolean).join(" ") || undefined}
      disabled={disabled || working} aria-busy={mine && working ? true : undefined}>
      {mine && working && <span className="spinner" aria-hidden="true" />}{children}
    </button>
  );
}
