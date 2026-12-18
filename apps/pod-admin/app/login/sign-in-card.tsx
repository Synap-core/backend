"use client";

/**
 * The `/login` page's one card: the sign-in form (`LoginForm`) and the
 * passkey step right after a Synap Cloud sign-in (`CloudPasskeyStep`) draw
 * inside it, so the page keeps one look whichever is shown.
 */
import type { ReactNode } from "react";
import { Card, CardBody } from "@heroui/react";
import { ShieldCheck } from "lucide-react";

export function SignInCard({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-6 py-16">
      <Card
        radius="lg"
        shadow="none"
        className="pa-glass w-full max-w-md bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10"
      >
        <CardBody className="flex flex-col gap-5 p-8">
          <span
            aria-hidden
            className="glass-icon flex h-12 w-12 items-center justify-center self-start"
            style={{ background: "rgba(34, 197, 94, 0.18)" }}
          >
            <ShieldCheck
              className="h-5 w-5 text-foreground/85"
              strokeWidth={2}
            />
          </span>
          {children}
        </CardBody>
      </Card>
    </main>
  );
}
