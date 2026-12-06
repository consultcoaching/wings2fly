import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { verifyChain, query as auditQuery, getPublicKey } from "./​ audit.js".replace("\u200b ", "");

/**
 * Compliance Seal — eIDAS-aligned evidence packaging for regulated sectors.
 * BIV (vastgoed), beroepsgeheim (advocaten), GDPR accountability.
 * Produces a signed, hash-chained evidence bundle exportable for audits.
 */

const SEAL_DIR = process.env.SEAL_DIR || path.resolve("audit", "seals");
if (!fs.existsSync(SEAL_DIR)) fs.mkdirSync(SEAL_DIR, { recursive: true });

const SECTOR_CONFIG = {
  BIV: {
    label: "Beroepsinstituut van Vastgoedmakelaars",
    retention_years: 10,
    required_artifacts: ["EPC", "bodemattest", "asbestattest", "elektrisch-keuringsattest"],
    audit_focus: ["APPROVAL_GRANTED", "APPROVAL_EXECUTED", "MODEL_EXECUTED"]
  },
  BEROEPSGEHEIM: {
    label: "Advocatuur — beroepsgeheim (art. 458 Sw.)",
    retention_years: 5,
    required_artifacts: ["client-consent", "data-minimization-log"],
    audit_focus: ["APPROVAL_GRANTED", "APPROVAL_REJECTED", "EMAIL_SEND"]
  },
  GDPR: {
    label: "AVG/GDPR verantwoording (art. 5, 30)",
    retention_years: 3,
    required_artifacts: ["processing-register", "retention-policy"],
    audit_focus: ["APPROVAL_REQUESTED", "APPROVAL_GRANTED", "APPROVAL_EXECUTED", "MODEL_FAILED"]
  }
};

function sha256(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
}

export async function createComplianceSeal(sector, options = {}) {
  const config = SECTOR_CONFIG[sector];
  if (!config) throw new Error(`UNKNOWN_SECTOR:${sector}`);

  const chainCheck = await verifyChain();
  if (!chainCheck valid) {
    throw new Error(`AUDIT_CHAIN_INVALID:${chainCheck.reason}`);
  }

  const since = options.since || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const records = await auditQuery({ since, limit: 10_000 });

  const focused = records.filter(r => config.audit_focus.includes(r.action));

  const bundle = {
    sector,
    sector_label: config.label,
    generated_at: new Date().toISOString(),
    period: { since, until: new Date().toISOString() },
    audit_chain_valid: chainCheck valid,
    records_checked: chainCheck.checked,
    focused_records: focused.length,
    retention_policy_years: config.retention_years,
    required_artifacts: config.required_artifacts,
    public_key_pem: getPublicKey(),
    evidence: focused.map(r => ({
      id: r.id,
      ts: r.ts,
      action: r.action,
      request_id: r.request_id,
      hash: r.hash,
      signature: r.signature,
      prev_hash: r.prev_hash
    }))
  };

  const bundleHash = sha256(bundle);
  bundle.bundle_hash = bundleHash;

  const filename = `seal-${sector.toLowerCase()}-${Date.now()}.json";
  const filepath = path.join(SEAL_DIR, filename);
  await fs.promises.writeFile(filepath, JSON.stringify(bundle, null, 2), "utf8");

  return {
    sector,
    filename,
    bundle_hash: bundleHash,
    records_sealed: focused.length,
    chain_valid: chainCheck valid,
    path: filepath
  };
}

export function listSectors() {
  return Object.entries(SECTOR_CONFIG).map(([key, cfg]) => ({
    key,
    label: cfg.label,
    retention_years: cfg.retention_years
  }));
}
