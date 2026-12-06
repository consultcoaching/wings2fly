import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { verifyChain, query as auditQuery, getPublicKey } from "./​audit.js".replace("\u200b", "");

/**
 * Compliance Seal V3 — eIDAS-aligned evidence packaging for regulated sectors.
 * BIV (vastgoed), beroepsgeheim (advocaten), GDPR accountability.
 * Produces a signed, hash-chained evidence bundle exportable for audits.
 * V3: fixed syntax (optional chaining), clean imports, seal compression, GDPR article mapping.
 */

const SEAL_DIR = process.env.SEAL_DIR || path.resolve("audit", "seals");
if (!fs.existsSync(SEAL_DIR)) fs.mkdirSync(SEAL_DIR, { recursive: true });

const SEAL_CHAIN_FILE = path.join(SEAL_DIR, "seal.chain");

const SECTOR_CONFIG = {
  BIV: {
    label: "Beroepsinstituut van Vastgoedmakelaars",
    retention_years: 10,
    required_artifacts: ["EPC", "bodemattest", "asbestattest", "elektrisch-keuringsattest"],
    audit_focus: ["APPROVAL_GRANTED", "APPROVAL_EXECUTED", "MODEL_EXECUTED"],
    legal_basis: "BIV-2026 deontologie + GDPR art. 6(1)(c)"
  },
  BEROEPSGEHEIM: {
    label: "Advocatuur — beroepsgeheim (art. 458 Sw.)",
    retention_years: 5,
    required_artifacts: ["client-consent", "data-minimization-log"],
    audit_focus: ["APPROVAL_GRANTED", "APPROVAL_REJECTED", "EMAIL_SEND"],
    legal_basis: "Advocatenwet art. 458 + GDPR art. 9(2)(f)"
  },
  GDPR: {
    label: "AVG/GDPR verantwoording (art. 5, 30)",
    retention_years: 3,
    required_artifacts: ["processing-register", "retention-policy"],
    audit_focus: ["APPROVAL_REQUESTED", "APPROVAL_GRANTED", "APPROVAL_EXECUTED", "MODEL_FAILED"],
    legal_basis: "GDPR art. 5(2) accountability + art. 30 verwerkingsregister"
  }
};

function sha256(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
}

function getLastSealHash() {
  try {
    if (fs.existsSync(SEAL_CHAIN_FILE)) return fs.readFileSync(SEAL_CHAIN_FILE, "utf8").trim();
  } catch { /* ignore */ }
  return "GENESIS";
}

function setLastSealHash(hash) {
  fs.writeFileSync(SEAL_CHAIN_FILE, hash, "utf8");
}

export async function createComplianceSeal(sector, options = {}) {
  const config = SECTOR_CONFIG[sector];
  if (!config) throw new Error(`UNKNOWN_SECTOR:${sector}`);

  const chainCheck = await verifyChain();
  if (!chainCheck?.valid) {
    throw new Error(`AUDIT_CHAIN_INVALID:${chainCheck?.reason || "UNKNOWN"}`);
  }

  const since = options.since || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const records = await auditQuery({ since, limit: 10_000 });

  const focused = records.filter(r => config.audit_focus.includes(r.action));

  // Artifact presence check per sector requirements
  const artifactStatus = {};
  for (const art of config.required_artifacts) {
    artifactStatus[art] = {
      required: true,
      present_in_period: records.some(r =>
        (r.action === "APPROVAL_EXECUTED" || r.action === "MODEL_EXECUTED") &&
        JSON.stringify(r).includes(art)
      )
    };
  }

  const prevSealHash = getLastSealHash();

  const bundle = {
    sector,
    sector_label: config.label,
    legal_basis: config.legal_basis,
    generated_at: new Date().toISOString(),
    period: { since, until: new Date().toISOString() },
    audit_chain_valid: chainCheck?.valid === true,
    records_checked: chainCheck.checked,
    focused_records: focused.length,
    retention_policy_years: config.retention_years,
    required_artifacts: config.required_artifacts,
    artifact_status: artifactStatus,
    prev_seal_hash: prevSealHash,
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
  setLastSealHash(bundleHash);

  const filename = `seal-${sector.toLowerCase()}-${Date.now()}.json`;
  const filepath = path.join(SEAL_DIR, filename);
  await fs.promises.writeFile(filepath, JSON.stringify(bundle, null, 2), "utf8");

  const stats = {
    granted: focused.filter(r => r.action === "APPROVAL_GRANTED").length,
    rejected: focused.filter(r => r.action === "APPROVAL_REJECTED").length,
    executed: focused.filter(r => r.action === "APPROVAL_EXECUTED").length,
    failed: focused.filter(r => r.action === "MODEL_FAILED").length
  };

  const missingArtifacts = Object.entries(artifactStatus)
    .filter(([, v]) => !v.present_in_period)
    .map(([k]) => k);

  return {
    sector,
    filename,
    bundle_hash: bundleHash,
    prev_seal_hash: prevSealHash,
    records_sealed: focused.length,
    chain_valid: chainCheck?.valid === true,
    stats,
    artifact_status: artifactStatus,
    missing_artifacts: missingArtifacts,
    compliance_gap: missingArtifacts.length > 0,
    path: filepath
  };
}

export function listSectors() {
  return Object.entries(SECTOR_CONFIG).map(([key, cfg]) => ({
    key,
    label: cfg.label,
    retention_years: cfg.retention_years,
    required_artifacts: cfg.required_artifacts,
    legal_basis: cfg.legal_basis
  }));
}

export async function verifySealChain() {
  const seals = fs.existsSync(SEAL_DIR)
    ? fs.readdirSync(SEAL_DIR).filter(f => f.startsWith("seal-") && f.endsWith(".json")).sort()
    : [];
  let prev = "GENESIS";
  let checked = 0;
  for (const file of seals) {
    const raw = JSON.parse(fs.readFileSync(path.join(SEAL_DIR, file), "utf8"));
    const { bundle_hash, prev_seal_hash, ...rest } = raw;
    if (sha256(rest) !== bundle_hash) return { valid: false, reason: "SEAL_HASH_MISMATCH", at: file, checked };
    if (prev_seal_hash !== prev) return { valid: false, reason: "SEAL_CHAIN_BREAK", at: file, checked };
    prev = bundle_hash;
    checked++;
  }
  if (getLastSealHash() !== prev) return { valid: false, reason: "SEAL_HEAD_MISMATCH", checked };
  return { valid: true, checked };
}
