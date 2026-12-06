import { AdminShell } from "@/components/admin/shell";

export const metadata = { title: "Platform console" };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminShell>{children}</AdminShell>;
}
