import "@fontsource-variable/plus-jakarta-sans";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "Mind your Business", template: "%s · Mind your Business" },
  description: "Financial, operational and procurement intelligence for growing businesses.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#030813" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-ZA">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
