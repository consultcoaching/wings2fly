import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const AUDIT_DIR = process.env.AUDIT_DIR || path.resolve("audit");
const AUDIT_FILE = path.join(AUDIT_DIR, "audit.jsonl");
const CHAIN_FILE = path.join(AUDIT_DIR, "chain.head");
const KEY_DIR = path.join(AUDIT_DIR, "keys");
const PRIVATE_KEY_PATH = path.join(KEY_DIR, "audit_private.pem");
const PUBLIC_KEY_PATH = path.join(KEY_DIR, "audit_public.pem");

if (!fs.existsSync(AUDIT_DIR)) fs.mkdirSync(AUDIT_DIR, { recursive: true });
if (!fs.existsSync(KEY_DIR)) fs.mkdirSync(KEY_DIR, { recursive: true });

function ensureKeys() {
  if (!fs.existsSync(PRIVATE_KEY_PATH)) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    fs.writeFileSync(PRIVATE_KEY_PATH, privateKey.export({ type: "pkcs8", format: "pem" }));
    fs.writeFileSync(PUBLIC_KEY_PATH, publicKey.export({ type: "spki", format: "pem" }));
  }
}
ensureKeys();

function sha256(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
}

function sign(data) {
  const privateKey = crypto.createPrivateKey(fs.readFileSync(PRIVATE_KEY_PATH));
  const signature = crypto.sign(null, Buffer.from(typeof data === "string" ? data : JSON.stringify(data)), privateKey);
  return signature.toString("base64");
}

function verifySignature(data, signature) {
  const publicKey = crypto.createPublicKey(fs.readFileSync(PUBLIC_KEY_PATH));
  return crypto.verify(null, Buffer.from(typeof data === "string" ? data : JSON.stringify(data)), publicKey, Buffer.from(signature, "base64"));
}

function getLastHash() {
  try {
    if (fs.existsSync(CHAIN_FILE)) return fs.readFileSync(CHAIN_FILE, "utf8").trim();
  } catch {})
  return "GENESIS";
}

function setLastHash(hash) {
  fs.writeFileSync(CHAIN_FILE, hash, "utf8");
}

export async function append(entry) {
  const prev_hash = getLastHash();
  const payload = {
    ts: new Date().toISOString(),
    id: crypto.randomUUID(),
    prev_hash,
    ...entry
  };
  const hash = sha256(payload);
  const signature = sign(payload);
  const record = { ...payload, hash, signature };
  await fs.promises.appendFile(AUDIT_FILE, JSON.stringify(record) + "\n", "utf8");
  setLastHash(hash);
  return record;
}

export async function query({ limit = 100, action, approval_id, request_id, since } = {}) {
  if (!fs.existsSync(AUDIT_FILE)) return [];
  const content = await fs.promises.readFile(AUDIT_FILE, "utf8");
  const lines = content.trim().split("\n").filter(Boolean);
  let records = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (action) records = records.filter(r => r.action === action);
  if (approval_id) records = records.filter(r => r.approval_id === approval_id);
  if (request_id) records = records.filter(r => r.request_id === request_id);
  if (since) records = records.filter(r => r.ts >= since);
  return records.slice(-limit).reverse();
}

export async function verifyChain() {
  if (!fs.existsSync(AUDIT_FILE)) return { valid: true, checked: 0 };
  const content = await fs.promises.readFile(AUDIT_FILE, "utf8");
  const lines = content.trim().split("\n").filter(Boolean);
  let prev = "GENESIS";
  let checked = 0;
  for (const line of lines) {
    const record = JSON.parse(line);
    const { hash, signature, ...payload } = record;
    if (sha256(payload) !== hash) return { valid: false, reason: "HASH_MISMATCH", at: record.id, checked };
    if (!verifySignature(payload, signature)) return { valid: false, reason: "SIGNATURE_INVALID", at: record.id, checked };
    if (payload.prev_hash !== prev) return { valid: false, reason: "CHAIN_BREAK", at: record.id, checked };
    prev = hash;
    checked++;
  }
  if (getLastHash() !== prev) return { valid: false, reason: "HEAD_MISMATCH", checked };
  return { valid: true, checked };
}

export function getPublicKey() {
  return fs.readFileSync(PUBLIC_KEY_PATH, "utf8");
}
