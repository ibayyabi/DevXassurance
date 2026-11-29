"use client";

import { Button } from "@/components/ui/button";
import { useRouter } from "next/navigation";

export function LogoutButton() {
  const router = useRouter();

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  };

  return (
    <Button
      onClick={logout}
      variant="outline"
      size="sm"
      className="rounded-lg border-ui-border bg-surface text-ink shadow-none hover:bg-plan-track"
    >
      Sign out
    </Button>
  );
}
