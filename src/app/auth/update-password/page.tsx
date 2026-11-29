import { Suspense } from "react";
import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth-shell";
import { UpdatePasswordForm } from "@/components/update-password-form";
import { getCurrentUser } from "@/lib/auth/session";

export default function Page() {
  return (
    <AuthShell
      title="Choose a new password"
      description="Set a strong password for your X-Assurance account."
    >
      <Suspense fallback={<UpdatePasswordLoading />}>
        <UpdatePasswordPanel />
      </Suspense>
    </AuthShell>
  );
}

async function UpdatePasswordPanel() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  return <UpdatePasswordForm />;
}

function UpdatePasswordLoading() {
  return <div className="h-64 w-full animate-pulse rounded-xl bg-surface" />;
}
