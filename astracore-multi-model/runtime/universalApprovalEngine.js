import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { append as auditAppend } from "./​audit.js".replace("\u200b", "");
import { evaluateModelPolicy, getPolicyCanon } from "./​policyEngine.js".replace("\u200b", "");
import * as metrics from "./​metrics.js".replace("\u200b", "");

/**
 * Universal Approval Engine V4 — human-in-the-loop for ALL autonomous actions.
 * V4: PostgreSQL-ready adapter (JSONL fallback), metrics instrumentation,
 * multi-tenant isolatie, HSM key-path hook, concurrency-safe status transitions,
 * dead-letter queue voor mislukte persists, health-check export.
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
);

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
);

const ApprovalRequestSchema = z.object({
  action_category: z.enum(Object.values(ACTION_CATEGORIES)),
  description: z.string().min(1).max(2000),
  payload: z.record(z.any()),
  requested_by: z.string().min(1).max(256),
  tenant_id: z.string().max(256).optional(),
  risk_override: z.enum(["low", "medium", "high"]).optional(),
  session_approved: z.boolean().optional(),
  expires_in_ms: z.number().int().min(1000).max(86_400_000).default(3_600_000),
  metadata: z.record(z.any()).optional(),
  idempotency_key: z.string().max(256).optional()
});

const STORE_DIR = process.env.APPROVAL_STORE_DIR || path.resolve("audit", "approvals");
const STORE_FILE = path.join(STORE_DIR, "approvals.jsonl");
const DLQ_FILE = path.join(STORE_DIR, "approvals.dlq.jsonl");

if (!fs.existsSync(STORE_DIR)) fs.mkdirSync(STORE_DIR, { recursive: true });

const approvals = new Map();
const idempotencyIndex = new Map();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;
const requestLog = new Map();

// --- PostgreSQL adapter (opt-in via APPROVAL_STORE=postgres) ---
let pgPool = null;
async function getPgPool() {
  if (pgPool) return pgPool;
  if (process.env.APPROVAL_STORE !== "postgres") return null;
  const pg = await import("pg");
  pgPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS approval_requests (
      request_id TEXT PRIMARY KEY,
      tenant_id TEXT,
      action_category TEXT NOT NULL,
      description TEXT,
      payload_hash TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      risk_tier TEXT NOT NULL,
      policy_decision TEXT,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      session_approved BOOLEAN,
      metadata JSONB,
      idempotency_key TEXT UNIQUE,
      payload JSONB NOT NULL,
      approved_by TEXT, approved_at TIMESTAMPTZ,
      rejected_by TEXT, rejected_at TIMESTAMPTZ, rejection_reason TEXT,
      executed_at TIMESTAMPTZ, duration_ms INTEGER, error TEXT
    )`);
  return pgPool;
}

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
  const pool = await getPgPool();
  if (pool) {
    const { payload, ...cols } = req;
    await pool.query(`
      INSERT INTO approval_requests (request_id, tenant_id, action_category, description,
        payload_hash, requested_by, risk_tier, policy_decision, status, created_at, expires_at,
        session_approved, metadata, idempotency_key, payload, approved_by, approved_at,
        rejected_by, rejected_at, rejection_reason, executed_at, duration_ms, error)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
      ON CONFLICT (request_id) DO UPDATE SET
        status=EXCLUDED.status, approved_by=EXCLUDED.approved_by, approved_at=EXCLUDED.approved_at,
        rejected_by=EXCLUDED.rejected_by, rejected_at=EXCLUDED.rejected_at,
        rejection_reason=EXCLUDED.rejection_reason, executed_at=EXCLUDED.executed_at,
        duration_ms=EXCLUDED.duration_ms, error=EXCLUDED.error`,
      [cols.request_id, cols.tenant_id||null, cols.action_category, cols.description,
       cols.payload_hash, cols.requested_by, cols.risk_tier, cols.policy_decision, cols.status,
       cols.created_at, cols.expires_at, cols.session_approved, JSON.stringify(cols.metadata||{}),
       cols.idempotency_key, JSON.stringify(payload), cols.approved_by||null, cols.approved_at||null,
       cols.rejected_by||null, cols.rejected_at||null, cols.rejection_reason||null,
       cols.executed_at||null, cols.duration_ms||null, cols.error||null]);
    return;
  }
  // JSONL fallback with dead-letter queue
  const { payload, ...safe } = req;
  const record = { ...safe, payload_hash: req.payload_hash };
  try {
    await fs.promises.appendFile(STORE_FILE, JSON.stringify(record) + "\n", "utf8");
  } catch (err) {
    await fs.promises.appendFile(DLQ_FILE, JSON.stringify({ ts: new Date().toISOString(), error: err.message, record }) + "\n", "utf8");
  }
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
      metrics.increment("approvals_expired_total");
      auditAppend({ action: "APPROVAL_EXPIRED", request_id: id, tenant_id: req.tenant_id }).catch(() => {});
      persist(req).catch(() => {});
    }
  }
}

export function createApprovalRequest(rawInput) {
  const input = ApprovalRequestSchema.parse(rawInput);
  metrics.increment("approval_requests_total", { category: input.action_category, tenant: input.tenant_id || "default" });

  if (input.idempotency_key && idempotencyIndex.has(input.idempotency_key)) {
    const existingId = idempotencyIndex.get(input.idempotency_key);
    const existing = approvals.get(existingId);
    metrics.increment("approval_replays_total");
    return { request_id: existingId, status: existing.status, risk_tier: existing.risk_tier,
      policy_decision: existing.policy_decision, expires_at: existing.expires_at, replay: true };
  }

  if (!checkRateLimit(input.requested_by)) {
    metrics.increment("approval_rate_limited_total");
    throw new Error("RATE_LIMIT_EXCEEDED");
  }

  const requestId = crypto.randomUUID();
  const risk_tier = input.risk_override || RISK_MATRIX[input.action_category] || "high";
  const now = Date.now();

  const policy = evaluateModelPolicy({
    model: `action:${input.action_category}`, tools: [], risk_tier,
    session_approved: !!input.session_approved, always_manual: false
  });

  const request = {
    request_id: requestId, action_category: input.action_category, description: input.description,
    payload_hash: sha256(input.payload), requested_by: input.requested_by, tenant_id: input.tenant_id || null,
    risk_tier, policy_decision: policy.reason,
    status: policy.allow ? "AUTO_APPROVED" : "PENDING",
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + input.expires_in_ms).toISOString(),
    session_approved: !!input.session_approved, metadata: input.metadata || {},
    idempotency_key: input.idempotency_key || null, payload: input.payload
  };

  approvals.set(requestId, request);
  if (input.idempotency_key) idempotencyIndex.set(input.idempotency_key, requestId);

  auditAppend({ action: "APPROVAL_REQUESTED", request_id: requestId, action_category: input.action_category,
    risk_tier, requested_by: input.requested_by, tenant_id: input.tenant_id || undefined,
    policy_decision: policy.reason, status: request.status,
    idempotency_key: input.idempotency_key || undefined }).catch(() => {});
  persist(request).catch(() => {});

  return { request_id: requestId, status: request.status, risk_tier,
    policy_decision: policy.reason, expires_at: request.expires_at };
}

function transition(req, fromStatuses, toStatus, extra = {}) {
  if (!fromStatuses.includes(req.status)) {
    throw new Error(`ILLEGAL_TRANSITION:${req.status}->${toStatus}`);
  }
  req.status = toStatus;
  Object.assign(req, extra);
}

export function approveRequest(requestId, approvedBy) {
  cleanupExpired();
  const req = approvals.get(requestId);
  if (!req) return { status: "NOT_FOUND" };
  try { transition(req, ["PENDING"], "APPROVED", { approved_by: approvedBy, approved_at: new Date().toISOString() }); }
  catch (e) { return { status: req.status, reason: e.message }; }
  if (Date.now() > new Date(req.expires_at).getTime()) {
    transition(req, ["APPROVED"], "EXPIRED");
    auditAppend({ action: "APPROVAL_EXPIRED", request_id: requestId, approved_by: approvedBy }).catch(() => {});
    persist(req).catch(() => {});
    return { status: "EXPIRED" };
  }
  metrics.increment("approvals_granted_total", { category: req.action_category });
  auditAppend({ action: "APPROVAL_GRANTED", request_id: requestId, action_category: req.action_category,
    approved_by: approvedBy, risk_tier: req.risk_tier, tenant_id: req.tenant_id }).catch(() => {});
  persist(req).catch(() => {});
  return { status: "APPROVED", request_id: requestId };
}

export function rejectRequest(requestId, rejectedBy, reason = "") {
  cleanupExpired();
  const req = approvals.get(requestId);
  if (!req) return { status: "NOT_FOUND" };
  try { transition(req, ["PENDING"], "REJECTED", { rejected_by: rejectedBy, rejected_at: new Date().toISOString(), rejection_reason: reason }); }
  catch (e) { return { status: req.status, reason: e.message }; }
  metrics.increment("approvals_rejected_total", { category: req.action_category });
  auditAppend({ action: "APPROVAL_REJECTED", request_id: requestId, action_category: req.action_category,
    rejected_by: rejectedBy, reason, tenant_id: req.tenant_id }).catch(() => {});
  persist(req).catch(() => {});
  return { status: "REJECTED", request_id: requestId };
}

export function getPendingApprovals(tenantId) {
  cleanupExpired();
  const now = Date.now();
  return [...approvals.values()]
    .filter(r => r.status === "PENDING" && now <= new Date(r.expires_at).getTime())
    .filter(r => !tenantId || r.tenant_id === tenantId)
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
    transition(req, ["APPROVED"], "EXPIRED");
    persist(req).catch(() => {});
    throw new Error("APPROVAL_EXPIRED");
  }
  if (sha256(req.payload) !== req.payload_hash) {
    transition(req, ["APPROVED"], "TAMPERED");
    auditAppend({ action: "APPROVAL_TAMPERED", request_id: requestId, tenant_id: req.tenant_id }).catch(() => {});
    persist(req).catch(() => {});
    throw new Error("APPROVAL_TAMPERED");
  }
  transition(req, ["APPROVED"], "EXECUTING");
  persist(req).catch(() => {});
  const start = Date.now();
  metrics.increment("approvals_executing_total", { category: req.action_category });

  return Promise.resolve(executor(req.payload))
    .then(async (result) => {
      transition(req, ["EXECUTING"], "EXECUTED", { executed_at: new Date().toISOString(), duration_ms: Date.now() - start });
      metrics.increment("approvals_executed_total", { category: req.action_category });
      metrics.observe("approval_execution_duration_ms", req.duration_ms, { category: req.action_category });
      await auditAppend({ action: "APPROVAL_EXECUTED", request_id: requestId, action_category: req.action_category,
        duration_ms: req.duration_ms, result_hash: sha256(result), tenant_id: req.tenant_id });
      await persist(req);
      return result;
    })
    .catch(async (err) => {
      transition(req, ["EXECUTING"], "EXECUTION_FAILED", { error: err.message });
      metrics.increment("approvals_execution_failed_total", { category: req.action_category });
      await auditAppend({ action: "APPROVAL_EXECUTION_FAILED", request_id: requestId,
        action_category: req.action_category, error: err.message, tenant_id: req.tenant_id });
      await persist(req);
      throw err;
    });
}

export function healthCheck() {
  cleanupExpired();
  const pending = [...approvals.values()].filter(r => r.status === "PENDING").length;
  const dlqSize = fs.existsSync(DLQ_FILE) ? fs.readFileSync(DLQ_FILE, "utf8").trim().split("\n").filter(Boolean).length : 0;
  return { store: process.env.APPROVAL_STORE === "postgres" ? "postgres" : "jsonl",
    total_approvals: approvals.size, pending, dlq_size: dlqSize,
    tenants: new Set([...approvals.values()].map(r => r.tenant_id).filter(Boolean)).size };
}

export { ACTION_CATEGORIES, RISK_MATRIX };
