import "@/components/landing/landing.css";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Landing } from "@/components/landing/landing";

export const metadata: Metadata = {
  title: { absolute: "Mind your Business: run the business, keep the books, get funding-ready" },
  description:
    "Customers, work, people, stock and money in one place, with double-entry books underneath. Built for South African businesses: rand, SARS VAT, CIPC and POPIA. 14 days free, then R99 a month.",
  robots: { index: true, follow: true },
};

// Someone already signed in goes straight to their businesses, as before; everyone else sees the landing page.
// bos_at is the API's access cookie (path /). It is only a hint: an expired one lands on /businesses, which refreshes or asks to sign in.
export default async function Home() {
  if ((await cookies()).has("bos_at")) redirect("/businesses");
  return <Landing />;
}
