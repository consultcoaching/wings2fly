import fs from "node:fs";
import path from "node:path";

let canon = {
  low_risk_auto: true,
  always_manual_default: false,
  high_risk_tools_force_approval: true,
  max_tools_auto: 0
);

try {
  const p = path.resolve("canon/policy.json");
  if (fs.existsSync(p)) {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    canon = { ...canon, ...raw.model_control };
  }
} catch {})

export function evaluateModelPolicy(input) {
  const {
    model,
    tools = [],
    risk_tier = "medium",
    session_approved = false,
    always_manual = false
  } = input;

  if (!model) return { allow: false, reason: "MODEL_REQUIRED", approval_required: true };

  if (always_manual || canon.always_manual_default) {
    return { allow: false, reason: "ALWAYS_MANUAL", approval_required: true, regime: "manual" };
  }

  if (session_approved) {
    return { allow: true, reason: "SESSION_APPROVED", approval_required: false, regime: "session" };
  }

  if (canon.low_risk_auto && risk_tier === "low" && tools.length <= canon.max_tools_auto) {
    return { allow: true, reason: "LOW_RISK_AUTO", approval_required: false, regime: "risk" };
  }

  if (risk_tier === "high" || (canon.high_risk_tools_force_approval && tools.length > 0)) {
    return { allow: false, reason: "HIGH_RISK_OR_TOOLS", approval_required: true, regime: "risk" };
  }

  return { allow: false, reason: "APPROVAL_REQUIRED", approval_required: true, regime: "manual" };
}

export function getPolicyCanon() {
  return canon;
}
