import crypto from "node:crypto";
import { z } from "zod";

const GATEWAY_URL = process.env.LLM_GATEWAY_URL || "http://localhost:4000/v1";
const GATEWAY_KEY = process.env.LLM_GATEWAY_KEY || process.env.LITELLM_MASTER_KEY || "";
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 90_000);

function sha256(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const CallSchema = z.object({
  model: z.string().min(1).max(128),
  messages: z.array(z.object({ role: z.string(), content: z.any() }).max(50)),
  tools: z.array(z.any()).max(20).optional(),
  stream: z.boolean().default(false),
  metadata: z.record(z.any()).optional(),
  risk_tier: z.enum(["low", "medium", "high"]).default("medium")
});

async function fetchWithTimeout(url, options, timeout = TIMEOUT_MS) {
  const controller = new AbortController();
  const id = setTimeout(() => controller Abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

export async function callModel(rawInput, requestId = crypto.randomUUID()) {
  const input = CallSchema.parse(rawInput);
  if (JSON.stringify(input).length > 2_000_000) throw new Error("PAYLOAD_TOO_LARGE");

  const body = {
    model: input.model,
    messages: input.messages,
    stream: input.stream,
    max_tokens: input.metadata?.max_tokens || 4096,
    metadata: { ...(input.metadata || {}), source: "astracore", risk_tier: input.risk_tier, request_id: requestId }
  };
  if (input.tools) body.tools = input.tools;

  const res = await fetchWithTimeout(`${GATEWAY_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GATEWAY_KEY}`,
      "X-Request-ID": requestId
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GATEWAY_ERROR_${res.status}: ${text.slice(0, 500)}`)
  }

  const data = input.stream ? null : await res.json();

  return {
    status: "OK",
    model: input.model,
    response: data,
    request_hash: sha256({ model: input.model, messages: input.messages, tools: input.tools }),
    metadata: input.metadata,
    request_id: requestId
  };
}

export async function estimateCost(rawInput) {
  try {
    const input = CallSchema.parse(rawInput);
    const res = await fetchWithTimeout(`${GATEWAY_URL}/cost/estimate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${GATEWAY_KEY}` },
      body: JSON.stringify({ model: input.model, messages: input.messages })
    }, 15_000);
    if (!res.ok) return { estimated_usd: null, note: "ESTIMATE_UNAVAILABLE" };
    return await res.json();
  } catch {
    return { estimated_usd: null, note: "ESTIMATE_FAILED" };
  }
}

export async function listModels() {
  const res = await fetchWithTimeout(`${GATEWAY_URL}/models`, {
    headers: { Authorization: `Bearer ${GATEWAY_KEY}` }
  }, 10_000);
  if (!res.ok) throw new Error("MODELS_FETCH_FAILED");
  return res.json();
}
