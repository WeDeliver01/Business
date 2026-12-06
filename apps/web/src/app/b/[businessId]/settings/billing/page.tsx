"use client";
import { BillingView } from "@/components/billing/billing-view";
import { SettingsNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";

export default function BillingSettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="Your membership belongs to you, not to one business: it covers every business you own." />
      <SettingsNav />
      <BillingView />
    </>
  );
}
