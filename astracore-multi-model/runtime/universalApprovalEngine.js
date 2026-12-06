import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { append as auditAppend } from "./​audit.js".replace("\u200b", "");
import { evaluateModelPolicy, getPolicyCanon } from "./​policyEngine.js".replace("\u200b", "");

/**
 * Universal Approval Engine V3 — human-in-the-loop for ALL autonomous actions.
 * Extends beyond LLM calls: file ops, deployments, payments, emails, API calls.
 * Fail-closed: every action requires explicit approval unless canon allows auto.
 * V3: file-persistent store, clean imports, atomic writes, replay protection.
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
  metadata: z.record(z.any()).optional(),
  idempotency_key: z.string().max(256).optional()
});

const STORE_DIR = process.env.APPROVAL_STORE_DIR || path.resolve("audit", "approvals");
const STORE_FILE = path.join(STORE_DIR, "approvals.jsonl");

if (!fs.existsSync(STORE_DIR)) fs.mkdirSync(STORE_DIR, { recursive: true });

const approvals = new Map();
const idempotencyIndex = new Map(); // idempotency_key -> request_id
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;
const requestLog = new Map();

// --- Persistence: replay JSONL on startup ---
function loadStore() {
  if (!fs.existsSync(STORE_FILE)) return;
  const lines = fs.readFileSync(STORE_FILE, "utf8").trim().split("\n").filter(Boolean);
  for (const line of lines) {
    try {
      const req = JSON.parse(line);
      approvals.set(req.request_id, req);
      if (req.idempotency_key) idempotencyIndex.set(req.idempotency_key, req.request_id);
    } catch { /* skip corrupt line */ }
  }
}
loadStore();

async function persist(req) {
  const { payload, ...safe } = req;
  const record = { ...safe, payload_hash: req.payload_hash };
  await fs.promises.appendFile(STORE_FILE, JSON.stringify(record) + "\n", "utf8");
}

function sha256(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function checkRateLimit(requestedBy) {
  const now = Date.now();
  const log = requestLog.get(requestedBy) || [];
  const recent = log.filter(t => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) return false;
  recent.push(now);
  requestLog.set(requestedBy, recent);
  return true;
}

export function cleanupExpired() {
  const now = Date.now();
  for (const [id, req] of approvals) {
    if (req.status === "PENDING" && now > new Date(req.expires_at).getTime()) {
      req.status = "EXPIRED";
      auditAppend({ action: "APPROVAL_EXPIRED", request_id: id }).catch(() => {});
      persist(req).catch(() => {});
    }
  }
}

export function createApprovalRequest(rawInput) {
  const input = ApprovalRequestSchema.parse(rawInput);

  // Replay protection via idempotency key
  if (input.idempotency_key && idempotencyIndex.has(input.idempotency_key)) {
    const existingId = idempotencyIndex.get(input.idempotency_key);
    const existing = approvals.get(existingId);
    return {
      request_id: existingId,
      status: existing.status,
      risk_tier: existing.risk_tier,
      policy_decision: existing.policy_decision,
      expires_at: existing.expires_at,
      replay: true
    };
  }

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
    idempotency_key: input.idempotency_key || null,
    payload: input.payload
  };

  approvals.set(requestId, request);
  if (input.idempotency_key) idempotencyIndex.set(input.idempotency_key, requestId);

  auditAppend({
    action: "APPROVAL_REQUESTED",
    request_id: requestId,
    action_category: input.action_category,
    risk_tier,
    requested_by: input.requested_by,
    policy_decision: policy.reason,
    status: request.status,
    idempotency_key: input.idempotency_key || undefined
  }).catch(() => {});

  persist(request).catch(() => {});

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
    persist(req).catch(() => {});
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

  persist(req).catch(() => {});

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

  persist(req).catch(() => {});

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
    persist(req).catch(() => {});
    throw new Error("APPROVAL_EXPIRED");
  }

  // Payload integrity check: hash must match original
  if (sha256(req.payload) !== req.payload_hash) {
    req.status = "TAMPERED";
    auditAppend({ action: "APPROVAL_TAMPERED", request_id: requestId }).catch(() => {});
    persist(req).catch(() => {});
    throw new Error("APPROVAL_TAMPERED");
  }

  req.status = "EXECUTING";
  persist(req).catch(() => {});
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
      await persist(req);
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
      await persist(req);
      throw err;
    });
}

export { ACTION_CATEGORIES, RISK_MATRIX };
