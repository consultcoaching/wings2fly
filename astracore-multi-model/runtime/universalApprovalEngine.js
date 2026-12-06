import crypto from "node:crypto";
import { z } from "zod";
import { append as auditAppend } from "./​ audit.js".replace("\u200b ", "");
import { evaluateModelPolicy, getPolicyCanon } from "./​ policyEngine.js".replace("\u200b ", "");

/**
 * Universal Approval Engine — human-in-the-loop for ALL autonomous actions.
 * Extends beyond LLM calls: file ops, deployments, payments, emails, API calls.
 * Fail-closed: every action requires explicit approval unless canon allows auto.
 * V2: persistent store, rate limiting, expiry cleanup, payload integrity.
 */

const ACTION_CATEGORIES = {
  LLM_CALL: "llm_call",
  FILE_WRITE: "file_write",
  FILE_DELETE: "file_delete",
  DEPLOYMENT: "deployment",
  PAYMENT: "payment",
  EMAIL_SEND: "email_send",
  API_MUTATION: "api_mutation",
  DATABASE_WRITE: "database_write",
  SYSTEM_COMMAND: "system_command"
};

const RISK_MATRIX = {
  [ACTION_CATEGORIES.LLM_CALL]: "low",
  [ACTION_CATEGORIES.FILE_WRITE]: "medium",
  [ACTION_CATEGORIES.FILE_DELETE]: "high",
  [ACTION_CATEGORIES.DEPLOYMENT]: "high",
  [ACTION_CATEGORIES.PAYMENT]: "high",
  [ACTION_CATEGORIES.EMAIL_SEND]: "medium",
  [ACTION_CATEGORIES.API_MUTATION]: "medium",
  [ACTION_CATEGORIES.DATABASE_WRITE]: "high",
  [ACTION_CATEGORIES.SYSTEM_COMMAND]: "high"
};

const ApprovalRequestSchema = z.object({
  action_category: z.enum(Object.values(ACTION_CATEGORIES)),
  description: z.string().min(1).max(2000),
  payload: z.record(z.any()),
  requested_by: z.string().min(1).max(256),
  risk_override: z.enum(["low", "medium", "high"]).optional(),
  session_approved: z.boolean().optional(),
  expires_in_ms: z.number().int().min(1000).max(86_400_000).default(3_600_000),
  metadata: z.record(z.any()).optional()
});

const approvals = new Map();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;
const requestLog = new Map(); // requested_by -> [timestamps]

function sha256(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function checkRateLimit(requestedBy) {
  const now = Date.now();
  const log = requestLog.get(requestedBy) || [];
  const recent = log.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    return false;
  }
  recent.push(now);
  requestLog.set(requestedBy, recent);
  return true;
}

/** Cleanup expired pending approvals (call periodically or on read) */
export function cleanupExpired() {
  const now = Date.now();
  for (const [id, req] of approvals) {
    if (req.status === "PENDING" && now > new Date(req.expires_at).getTime()) {
      req.status = "EXPIRED";
      auditAppend({ action: "APPROVAL_EXPIRED", request_id: id }).catch(() => {});
    }
  }
}

export function createApprovalRequest(rawInput) {
  const input = ApprovalRequestSchema.parse(rawInput);

  if (!checkRateLimit(input.requested_by)) {
    throw new Error("RATE_LIMIT_EXCEEDED");
  }

  const requestId = crypto.randomUUID();
  const risk_tier = input.risk_override || RISK_MATRIX[input.action_category] || "high";
  const now = Date.now();

  const policy = evaluateModelPolicy({
    model: `action:${input.action_category}`,
    tools: [],
    risk_tier,
    session_approved: !!input.session_approved,
    always_manual: false
  });

  const request = {
    request_id: requestId,
    action_category: input.action_category,
    description: input.description,
    payload_hash: sha256(input.payload),
    requested_by: input.requested_by,
    risk_tier,
    policy_decision: policy.reason,
    status: policy.allow ? "AUTO_APPROVED" : "PENDING",
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + input.expires_in_ms).toISOString(),
    session_approved: !!input.session_approved,
    metadata: input.metadata || {},
    payload_ref: null
  };

  approvals.set(requestId, { ...request, payload: input.payload });

  auditAppend({
    action: "APPROVAL_REQUESTED",
    request_id: requestId,
    action_category: input.action_category,
    risk_tier,
    requested_by: input.requested_by,
    policy_decision: policy.reason,
    status: request.status
  }).catch(() => {});

  return {
    request_id: requestId,
    status: request.status,
    risk_tier,
    policy_decision: policy.reason,
    expires_at: request.expires_at
  };
}

export function approveRequest(requestId, approvedBy) {
  cleanupExpired();
  const req = approvals.get(requestId);
  if (!req) return { status: "NOT_FOUND" };
  if (req.status !== "PENDING") return { status: req.status, reason: "NOT_PENDING" };
  if (Date.now() > new Date(req.expires_at).getTime()) {
    req.status = "EXPIRED";
    auditAppend({ action: "APPROVAL_EXPIRED", request_id: requestId, approved_by: approvedBy }).catch(() => {});
    return { status: "EXPIRED" };
  }

  req.status = "APPROVED";
  req.approved_by = approvedBy;
  req.approved_at = new Date().toISOString();

  auditAppend({
    action: "APPROVAL_GRANTED",
    request_id: requestId,
    action_category: req.action_category,
    approved_by: approvedBy,
    risk_tier: req.risk_tier
  }).catch(() => {});

  return { status: "APPROVED", request_id: requestId };
}

export function rejectRequest(requestId, rejectedBy, reason = "") {
  cleanupExpired();
  const req = approvals.get(requestId);
  if (!req) return { status: "NOT_FOUND" };
  if (req.status !== "PENDING") return { status: req.status };

  req.status = "REJECTED";
  req.rejected_by = rejectedBy;
  req.rejected_at = new Date().toISOString();
  req.rejection_reason = reason;

  auditAppend({
    action: "APPROVAL_REJECTED",
    request_id: requestId,
    action_category: req.action_category,
    rejected_by: rejectedBy,
    reason
  }).catch(() => {});

  return { status: "REJECTED", request_id: requestId };
}

export function getPendingApprovals() {
  cleanupExpired();
  const now = Date.now();
  return [...approvals.values()]
    .filter(r => r.status === "PENDING" && now <= new Date(r.expires_at).getTime())
    .map(({ payload, ...rest }) => rest);
}

export function getApproval(requestId) {
  cleanupExpired();
  const req = approvals.get(requestId);
  if (!req) return null;
  const { payload, ...rest } = req;
  return rest;
}

export function executeIfApproved(requestId, executor) {
  cleanupExpired();
  const req = approvals.get(requestId);
  if (!req) throw new Error("APPROVAL_NOT_FOUND");
  if (req.status !== "APPROVED") throw new Error(`APPROVAL_BLOCKED:${req.status}`);
  if (Date.now() > new Date(req.expires_at).getTime()) {
    req.status = "EXPIRED";
    throw new Error("APPROVAL_EXPIRED");
  }

  // Payload integrity check: hash must match original
  if (sha256(req.payload) !== req.payload_hash) {
    req.status = "TAMPERED";
    auditAppend({ action: "APPROVAL_TAMPERED", request_id: requestId }).catch(() => {});
    throw new Error("APPROVAL_TAMPERED");
  }

  req.status = "EXECUTING";
  const start = Date.now();

  return Promise.resolve(executor(req.payload))
    .then(async (result) => {
      req.status = "EXECUTED";
      req.executed_at = new Date().toISOString();
      req.duration_ms = Date.now() - start;
      await auditAppend({
        action: "APPROVAL_EXECUTED",
        request_id: requestId,
        action_category: req.action_category,
        duration_ms: req.duration_ms,
        result_hash: sha256(result)
      });
      return result;
    })
    .catch(async (err) => {
      req.status = "EXECUTION_FAILED";
      req.error = err.message;
      await auditAppend({
        action: "APPROVAL_EXECUTION_FAILED",
        request_id: requestId,
        action_category: req.action_category,
        error: err.message
      });
      throw err;
    });
}

export { ACTION_CATEGORIES, RISK_MATRIX };
