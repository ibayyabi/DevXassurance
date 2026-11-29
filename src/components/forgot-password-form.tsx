"use client";

import { cn } from "@/lib/utils";
import Link from "next/link";

// The pure-PostgreSQL stack ships no transactional email service, so password
// recovery is handled out-of-band by a PMC administrator (or, for signed-in
// users, via /auth/update-password).
export function ForgotPasswordForm({
  className,
  ...props
}: React.ComponentPropsWithoutRef<"div">) {
  return (
    <div className={cn("w-full", className)} {...props}>
      <div className="rounded-2xl border border-ui-border bg-base p-6 text-sm leading-6 text-ink-muted">
        This deployment does not send password reset emails. Ask your PMC
        administrator to reset your password, or — if you are still signed in —
        change it directly in{" "}
        <Link
          href="/auth/update-password"
          className="font-semibold text-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
        >
          the password page
        </Link>
        .
      </div>
      <div className="mt-8 border-t border-ui-border pt-6 text-center text-sm text-ink-muted">
        Remember your password?{" "}
        <Link
          href="/login"
          className="font-semibold text-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
        >
          Sign in
        </Link>
      </div>
    </div>
  );
}
