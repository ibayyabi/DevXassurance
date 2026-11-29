import { redirect } from "next/navigation";

import { AuthShell } from "@/components/auth-shell";
import { UpdatePasswordForm } from "@/components/update-password-form";
import { getCurrentUser } from "@/lib/auth/session";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  return (
    <AuthShell
      title="Choose a new password"
      description="Set a strong password for your X-Assurance account."
    >
      <UpdatePasswordForm />
    </AuthShell>
  );
}
