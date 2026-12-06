import crypto from "node:crypto";
import { callModel } from "../runtime/modelGateway.js";
import { evaluateModelPolicy } from "../runtime/policyEngine.js";
import { createArtifact } from "../runtime/artifactEngine.js";
import { append as auditAppend } from "../runtime/audit.js";

async function fetchWithTimeout(url, options, timeout = 90_000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller Abort(), timeout);
  try { return await fetch(url, { ...options, signal: controller.signal }); }
  finally { clearTimeout(id); }
}

router.post("/execute", async (req, res) => {
  const requestId = crypto.randomUUID();
  const { approval_id, stream = false } = req.body;
  const approval = await store.getApproval(approval_id);
  if (!approval || approval.status !== "APPROVED") {
    return res.status(403).json({ status: "BLOCKED", reason: "NOT_APPROVED", request_id: requestId });
  }
  const policy = evaluateModelPolicy({
    model: approval.payload.model,
    tools: approval.payload.tools || [],
    risk_tier: approval.payload.risk_tier || "medium",
    session_approved: !!approval.payload.session_approved,
    always_manual: !!approval.payload.always_manual
  });
  if (policy.approval_required) {
    return res.status(403).json({ status: "BLOCKED", reason: policy.reason, request_id: requestId });
  }
  try {
    const result = await callModel({
      model: approval.payload.model,
      messages: approval.payload.messages,
      tools: approval.payload.tools,
      stream,
      metadata: { approval_id, run_id: approval.run_id },
      risk_tier: approval.payload.risk_tier
    }, requestId);
    const artifact = await createArtifact({ type: "model_response", content: result.response, hash: result.request_hash, metadata: result.metadata });
    await auditAppend({ action: "MODEL_EXECUTED", approval_id, model: result.model, artifact_id: artifact.id, request_id: requestId });
    res.json({ status: "OK", result, artifact_id: artifact.id, request_id: requestId });
  } catch (err) {
    await auditAppend({ action: "MODEL_FAILED", approval_id, error: err.message, request_id: requestId });
    res.status(500).json({ status: "ERROR", reason: err.message, request_id: requestId });
  }
});

router.get("/runs/:approval_id/stream", async (req, res) => {
  const requestId = crypto.randomUUID();
  const approval = await store.getApproval(req.params.approval_id);
  if (!approval || approval.status !== "APPROVED") {
    return res.status(403).json({ status: "BLOCKED", reason: "NOT_APPROVED", request_id: requestId });
  }
  const policy = evaluateModelPolicy({ model: approval.payload.model, tools: approval.payload.tools || [], risk_tier: approval.payload.risk_tier || "medium", session_approved: !!approval.payload.session_approved, always_manual: !!approval.payload.always_manual });
  if (policy.approval_required) {
    return res.status(403).json({ status: "BLOCKED", reason: policy.reason, request_id: requestId });
  }
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Request-ID", requestId);
  const gatewayRes = await fetchWithTimeout(`${process.env.LLM_GATEWAY_URL}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.LLM_GATEWAY_KEY}`, Accept: "text/event-stream", "X-Request-ID": requestId },
    body: JSON.stringify({ model: approval.payload.model, messages: approval.payload.messages, stream: true, max_tokens: 4096 })
  });
  if (!gatewayRes.body) return res.end();
  const reader = gatewayRes.body.getReader();
  const decoder = new TextDecoder();
  const cleanup = () => { reader.cancel().catch(() => {}); res.end(); };
  req.on("close", cleanup);
  req.on("aborted", cleanup);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(decoder.decode(value));
    }
  } catch (err) {
    await auditAppend({ action: "STREAM_ERROR", approval_id: req.params.approval_id, error: err.message, request_id: requestId });
  } finally { cleanup(); }
});

router.post("/runs/:approval_id/kill", async (req, res) => {
  const requestId = crypto.randomUUID();
  await store.updateApproval(req.params.approval_id, { status: "CANCELLED" });
  await auditAppend({ action: "RUN_KILLED", approval_id: req.params.approval_id, request_id: requestId });
  res.json({ status: "OK", request_id: requestId });
});
