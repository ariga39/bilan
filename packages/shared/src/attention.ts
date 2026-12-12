export const prStates = ["open", "draft", "merged", "closed"] as const;
export type PRStateFilter = (typeof prStates)[number];
export function isPRStateFilter(value: unknown): value is PRStateFilter {
  return prStates.some((state) => state === value);
}

export const attentionPriority = [
  "merge_conflict",
  "ci_failed",
  "changes_requested",
  "ready_to_merge",
] as const;
export type AttentionReason = (typeof attentionPriority)[number];

export function attentionReasons(pr: {
  mergeable: string | null;
  merge_state_status: string | null;
  review_decision: string | null;
  is_draft: number;
  ci_state: string | null;
  ci_head_sha: string | null;
  head_sha: string | null;
}): Array<AttentionReason> {
  const reasons: Array<AttentionReason> = [];
  const current = pr.head_sha && pr.head_sha === pr.ci_head_sha;
  if (pr.mergeable === "CONFLICTING" || pr.merge_state_status === "DIRTY") {
    reasons.push("merge_conflict");
  }
  if (current && (pr.ci_state === "FAILURE" || pr.ci_state === "ERROR")) {
    reasons.push("ci_failed");
  }
  if (pr.review_decision === "CHANGES_REQUESTED") {
    reasons.push("changes_requested");
  }
  if (
    !pr.is_draft &&
    pr.mergeable === "MERGEABLE" &&
    pr.merge_state_status === "CLEAN" &&
    (pr.review_decision === null || pr.review_decision === "APPROVED") &&
    current &&
    (pr.ci_state === "SUCCESS" || pr.ci_state === "NONE")
  ) {
    reasons.push("ready_to_merge");
  }
  return reasons;
}
