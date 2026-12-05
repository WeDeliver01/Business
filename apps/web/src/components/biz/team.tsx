"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormDialog, keepOpen, orNull } from "@/components/forms/form-dialog";
import { PersonSelect } from "@/components/biz/people";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { useBiz } from "@/lib/hooks/business";

export const employmentTypes = ["full_time", "part_time", "contract", "temporary", "intern"] as const;
export const employeeStatuses = ["onboarding", "active", "offboarding", "former"] as const;
export const leaveTypes = ["annual", "sick", "family_responsibility", "maternity", "parental", "study", "unpaid", "other"] as const;
export const label = (s: string | null | undefined) => (s ?? "").replace(/_/g, " ");

export function useTeams() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/teams", { params: { path } }, { staleTime: 60_000 });
}

export function useEmployees() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/employees", { params: { path } }, { staleTime: 60_000 });
}

/** Add or edit an employee. On create, an onboarding checklist can be started at the same time. */
export function EmployeeDialog({ employee, onClose }: { employee?: Schemas["EmployeeProfile"]; onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const teams = useTeams().data?.data ?? [];
  const people = (useEmployees().data?.data ?? []).filter((e) => e.id !== employee?.id && e.status !== "former");
  const templates = $api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-templates", { params: { path, query: { category: "onboarding" } } }, { enabled: !employee }).data?.data ?? [];
  const [v, setV] = useState({
    full_name: employee?.full_name ?? "", job_title: employee?.job_title ?? "", email: employee?.email ?? "", phone: employee?.phone ?? "",
    employee_number: employee?.employee_number ?? "", employment_type: employee?.employment_type ?? "full_time", status: employee?.status ?? "onboarding",
    team_id: employee?.team_id ?? "", manager_id: employee?.manager_id ?? "", start_date: employee?.start_date ?? "", end_date: employee?.end_date ?? "",
    leave: employee?.annual_leave_days != null ? String(employee.annual_leave_days) : "15", user_id: employee?.user_id ?? "", template: "",
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog wide title={employee ? `Edit ${employee.full_name}` : "Add an employee"} submitLabel={employee ? "Save" : "Add employee"} success={employee ? "Employee saved" : "Employee added"} onClose={onClose}
      onSubmit={async () => {
        const body = {
          full_name: v.full_name, job_title: orNull(v.job_title), email: orNull(v.email), phone: orNull(v.phone), employee_number: orNull(v.employee_number),
          employment_type: v.employment_type, status: v.status, team_id: orNull(v.team_id), manager_id: orNull(v.manager_id),
          clear_team: !!employee && v.team_id === "" && !!employee.team_id, clear_manager: !!employee && v.manager_id === "" && !!employee.manager_id,
          start_date: orNull(v.start_date), end_date: orNull(v.end_date), annual_leave_days: v.leave.trim() ? Number(v.leave) : null, user_id: orNull(v.user_id),
        };
        if (employee) {
          await fetchClient.PATCH("/api/v1/businesses/{businessID}/employees/{id}", { params: { path: { ...path, id: employee.id } }, body });
        } else {
          const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/employees", { params: { path }, body: { ...body, onboarding_template_id: orNull(v.template) } });
          if (data) {
            router.push(`/b/${businessID}/team/${data.id}`);
            return keepOpen;
          }
        }
      }}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Full name" htmlFor="em-name" className="sm:col-span-2"><Input id="em-name" required value={v.full_name} onChange={set("full_name")} /></Field>
        <Field label="Employee number" htmlFor="em-num"><Input id="em-num" value={v.employee_number} onChange={set("employee_number")} /></Field>
        <Field label="Job title" htmlFor="em-title"><Input id="em-title" value={v.job_title} onChange={set("job_title")} /></Field>
        <Field label="Email" htmlFor="em-email"><Input id="em-email" type="email" value={v.email} onChange={set("email")} /></Field>
        <Field label="Phone" htmlFor="em-phone"><Input id="em-phone" type="tel" value={v.phone} onChange={set("phone")} /></Field>
        <Field label="Team" htmlFor="em-team"><Select id="em-team" value={v.team_id} onChange={set("team_id")}><option value="">No team</option>{teams.filter((t) => t.is_active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
        <Field label="Reports to" htmlFor="em-mgr"><Select id="em-mgr" value={v.manager_id} onChange={set("manager_id")}><option value="">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select></Field>
        <Field label="Login" htmlFor="em-user" hint="Links the employee to a member account"><PersonSelect id="em-user" value={v.user_id} onChange={(user_id) => setV({ ...v, user_id })} none="No login" /></Field>
        <Field label="Employment" htmlFor="em-type"><Select id="em-type" value={v.employment_type} onChange={set("employment_type")}>{employmentTypes.map((t) => <option key={t} value={t}>{label(t)}</option>)}</Select></Field>
        <Field label="Status" htmlFor="em-status"><Select id="em-status" value={v.status} onChange={set("status")}>{employeeStatuses.map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
        <Field label="Annual leave days" htmlFor="em-leave"><Input id="em-leave" inputMode="decimal" value={v.leave} onChange={set("leave")} /></Field>
        <Field label="Start date" htmlFor="em-start"><Input id="em-start" type="date" value={v.start_date} onChange={set("start_date")} /></Field>
        <Field label="End date" htmlFor="em-end"><Input id="em-end" type="date" value={v.end_date} onChange={set("end_date")} /></Field>
        {!employee && templates.length > 0 && (
          <Field label="Start onboarding" htmlFor="em-onb"><Select id="em-onb" value={v.template} onChange={set("template")}><option value="">No checklist</option>{templates.filter((t) => t.is_active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
        )}
      </div>
    </FormDialog>
  );
}

/** Request leave for yourself, or for someone else with team.manage. */
export function LeaveDialog({ employeeId, onClose }: { employeeId?: string; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ type: "annual", start: "", end: "", reason: "", half: false });
  return (
    <FormDialog title="Request leave" description="Weekdays are counted; public holidays are not deducted automatically." submitLabel="Send request" success="Leave requested" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/leave-requests", {
        params: { path },
        body: { employee_id: employeeId ?? null, leave_type: v.type, start_date: v.start, end_date: v.end || v.start, reason: orNull(v.reason), days: v.half ? 0.5 : null },
      })}>
      <Field label="Type" htmlFor="lv-type"><Select id="lv-type" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })}>{leaveTypes.map((t) => <option key={t} value={t}>{label(t)}</option>)}</Select></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From" htmlFor="lv-start"><Input id="lv-start" type="date" required value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></Field>
        <Field label="To" htmlFor="lv-end" hint="Same day if empty"><Input id="lv-end" type="date" value={v.end} min={v.start} onChange={(e) => setV({ ...v, end: e.target.value })} /></Field>
      </div>
      {(!v.end || v.end === v.start) && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.half} onChange={(e) => setV({ ...v, half: e.target.checked })} /> Half a day</label>}
      <Field label="Note for the approver" htmlFor="lv-why"><Textarea id="lv-why" rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
    </FormDialog>
  );
}

/** Approve or reject a leave request. A rejection needs a reason. */
export function DecideLeaveDialog({ request, decision, onClose }: {
  request: Pick<Schemas["LeaveRequest"], "id" | "employee_name"> & { summary?: string; leave_type?: string; days?: number };
  decision: "approve" | "reject"; onClose: () => void;
}) {
  const { path } = useBiz();
  const [note, setNote] = useState("");
  const reject = decision === "reject";
  return (
    <FormDialog title={`${reject ? "Reject" : "Approve"} leave for ${request.employee_name}`} description={request.summary ?? `${label(request.leave_type)} leave, ${request.days} days`}
      submitLabel={reject ? "Reject" : "Approve"} success={reject ? "Leave rejected" : "Leave approved"} onClose={onClose} disabled={reject && !note.trim()}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/leave-requests/{id}/decide", { params: { path: { ...path, id: request.id } }, body: { decision, note: orNull(note) } })}>
      <Field label={reject ? "Reason" : "Note (optional)"} htmlFor="ld-note"><Textarea id="ld-note" rows={2} required={reject} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </FormDialog>
  );
}
