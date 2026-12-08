import { PERMISSION_RANK, type PermissionLevel, type UserRole } from "@forge/contracts";

/** Actions that always need a human: the system never performs them on an agent's say-so. */
export const PROTECTED_ACTIONS = [
  "deploy.production",
  "data.destroy",
  "permission.change",
  "policy.change",
  "secret.rotate",
  "pull_request.merge",
  "budget.raise",
  "control_plane.release",
] as const;
export type ProtectedAction = (typeof PROTECTED_ACTIONS)[number];

export class PolicyViolation extends Error {
  constructor(
    readonly rule: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * An agent's permission level can only be changed by a human with admin rights, and never upwards
 * by an agent identity. Self-grants are refused even for admins acting through an agent session.
 */
export function assertPermissionChangeAllowed(input: {
  actorType: "user" | "agent" | "system" | "service";
  actorRole?: UserRole;
  from: PermissionLevel;
  to: PermissionLevel;
}): void {
  if (input.actorType !== "user") {
    throw new PolicyViolation(
      "permission.self_grant",
      "Only a human administrator can change agent permissions",
    );
  }
  if (input.actorRole !== "owner" && input.actorRole !== "admin") {
    throw new PolicyViolation("permission.role", "Only owners and admins can change agent permissions");
  }
  if (PERMISSION_RANK[input.to] === PERMISSION_RANK.execute && input.actorRole !== "owner") {
    throw new PolicyViolation("permission.execute", "Only an owner can give an agent the execute level");
  }
}

/** Code authors never decide their own acceptance. */
export function assertIndependentReviewer(authorAgentIds: string[], reviewerAgentId: string): void {
  if (authorAgentIds.includes(reviewerAgentId)) {
    throw new PolicyViolation(
      "review.independence",
      "The reviewer authored part of this change; assign an independent reviewer",
    );
  }
}

const ROLE_RANK: Record<UserRole, number> = { viewer: 1, reviewer: 2, engineer: 3, admin: 4, owner: 5 };

export function roleAtLeast(role: UserRole, min: UserRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[min];
}

/** Who may approve what: high and critical approvals need a reviewer or above, critical needs an admin. */
export function canApprove(role: UserRole, risk: "low" | "moderate" | "high" | "critical"): boolean {
  if (risk === "critical") return roleAtLeast(role, "admin");
  return roleAtLeast(role, "reviewer");
}
