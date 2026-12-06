import { listModels, estimateCost } from "../runtime/modelGateway.js";
import { evaluateModelPolicy, getPolicyCanon } from "../runtime/policyEngine.js";
import { query as auditQuery, verifyChain, getPublicKey } from "../runtime/audit.js";
import { z } from "zod";

const PreviewSchema = z.object({ model: z.string(), tools: z.array(z.any()).optional(), risk_tier: z.enum(["low", "medium", "high"]).default("medium"), session_approved: z.boolean().optional(), always_manual: z.boolean().optional() });

router.get("/models", async (req, res) => {
  const models = await listModels();
  res.json({ status: "OK", models });
});

router.post("/policy/preview", (req, res) => {
  const input = PreviewSchema.parse(req.body);
  const decision = evaluateModelPolicy(input);
  res.json({ status: "OK", decision, canon: getPolicyCanon() });
});

router.post("/cost/estimate", async (req, res) => {
  const estimate = await estimateCost(req.body);
  res.json({ status: "OK", estimate });
});

router.get("/canon", (req, res) => {
  res.json({ status: "OK", canon: getPolicyCanon() });
});

router.get("/audit", async (req, res) => {
  const { limit, action, approval_id, request_id, since } = req.query;
  const records = await auditQuery({ limit: Number(limit) || 100, action, approval_id, request_id, since });
  res.json({ status: "OK", count: records.length, records });
});

router.get("/audit/verify", async (req, res) => {
  const result = await verifyChain();
  res.json({ status: result.valid ? "OK" : "TAMPERED", ...result });
});

router.get("/audit/public-key", (req, res) => {
  res.type("text/plain").send(getPublicKey());
});
