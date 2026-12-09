"use client";
import { SubNav } from "@/components/docs/sub-nav";

export const FundingAdminNav = () => <SubNav absolute items={[
  { href: "/admin/funding", label: "Interests", exact: true }, { href: "/admin/funding/providers", label: "Providers" },
  { href: "/admin/funding/opportunities", label: "Opportunities" }, { href: "/admin/funding/disclosures", label: "Disclosure log" },
]} />;

export const GovernanceNav = () => <SubNav absolute items={[
  { href: "/admin/governance", label: "Documents", exact: true }, { href: "/admin/governance/requests", label: "Requests" },
  { href: "/admin/governance/purposes", label: "Purposes and retention" }, { href: "/admin/governance/incidents", label: "Incidents" },
  { href: "/admin/governance/models", label: "Health score models" }, { href: "/admin/governance/consents", label: "Consent lookup" },
]} />;

export const statusOptions = [
  { value: "", label: "All" }, { value: "open", label: "Open" }, { value: "submitted", label: "Submitted" }, { value: "under_review", label: "Under review" },
  { value: "awaiting_information", label: "Awaiting information" }, { value: "opportunity_identified", label: "Opportunity identified" },
  { value: "application_available", label: "Application available" }, { value: "application_submitted", label: "Application submitted" },
  { value: "closed", label: "Closed" }, { value: "withdrawn", label: "Withdrawn" },
];

export const providerTypeLabels: Record<string, string> = {
  commercial_bank: "Commercial bank", registered_credit_provider: "Registered credit provider", development_finance_institution: "Development finance institution",
  asset_finance: "Asset finance", invoice_finance: "Invoice finance", other_financial_services_provider: "Other financial services provider",
};

export const opportunityStatusLabels: Record<string, string> = {
  draft: "Draft", coming_soon: "Coming soon", awaiting_verification: "Awaiting verification", published: "Published", expired: "Expired", withdrawn: "Withdrawn",
};
