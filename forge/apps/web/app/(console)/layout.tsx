"use client";
import type { ReactNode } from "react";
import { Shell } from "@/components/shell";
import { LiveProvider } from "@/lib/live";

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <LiveProvider>
      <Shell>{children}</Shell>
    </LiveProvider>
  );
}
