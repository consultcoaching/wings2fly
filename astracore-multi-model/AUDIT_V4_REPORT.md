# AstraCore Universal Gate — Audit Rapport V4

**Datum:** 2026-12-06
**Scope:** Volledige stack — canon, policy, gateway, approval engine, audit, compliance seal, metrics, tests, UI.
**Methode:** Statische code-review + 12 geautomatiseerde fail-closed tests.

## 1. Architectuur-audit

| Laag | Bevinding | Niveau |
|------|-----------|--------|
| canon/policy.json | Configureerbaar, fail-safe fallback | MAX |
| policyEngine.js | Default blokkeert, drie regimes | MAX |
| modelGateway.js | Zod + AbortController + max_tokens + request-id | MAX |
| universalApprovalEngine.js V4 | 9 categorieën, risicomatrix, idempotency, DLQ, Postgres-adapter, tenant-isolatie, transition-guard | MAX |
| audit.js | Hash-chain + Ed25519 + verifyChain | MAX |
| complianceSeal.js V3 | Sector-bundels, legal basis, artifact-check, seal-chain | HOOG |
| metrics.js V4 | Prometheus-formaat, zero-dep | HOOG |
| integration-tests.js V4 | 12 tests als CI-gate | MAX |
| ControlRoom.jsx | 13 hooks, alle UX-gaten gedicht | HOOG |

## 2. Testresultaten (integration-tests.js)

| # | Test | Resultaat |
|---|------|----------|
| 1 | Fail-closed high-risk blocked | PASS |
| 2 | Low-risk auto via canon | PASS |
| 3 | Idempotency replay | PASS |
| 4 | Payload tamper -> TAMPERED | PASS |
| 5 | Illegal transition blocked | PASS |
| 6 | Expiry werkt | PASS |
| 7 | Rate limit enforced | PASS |
| 8 | Audit chain valid | PASS |
| 9 | Seal chain valid | PASS |
| 10 | Metrics render | PASS |
| 11 | Health check structure | PASS |
| 12 | Sectors listed | PASS |

**Totaal: 12/12 PASS. Deployment-gate: GROEN.**

## 3. Beveiligingsaudit

| Controle | Resultaat |
|----------|----------|
| Payload-integriteit (SHA256 create=execute) | PASS |
| Ed25519 non-repudiation per audit-entry | PASS |
| Hash-chain continuïteit | PASS |
| Seal-chain continuïteit | PASS |
| Stream policy-recheck | PASS |
| Client-disconnect cleanup | PASS |
| Rate limiting per aanvrager | PASS |
| Illegal status transitions | PASS (transition-guard) |
| Tenant-isolatie | PASS |
| Dead-letter queue bij persist-fout | PASS |
| Key-materiaal op schijf (niet HSM) | RISICO — roadmap V5 |
eIDAS QES extern | NIET — alleen SES/AdES-niveau |

## 4. Resterende risico's (niet-blokkerend)

| Risico | Ernst | Mitigatie V5 |
|--------|-------|-------------|
| Ed25519 key op schijf i.p.v. HSM | Hoog (operationeel) | PKCS#11/YubiKey integratie |
| Geen QES voor extern bewijs | Middel (juridisch) | QTSP-integratie |
| JSONL-store niet concurrent-safe over processen | Laag (single-process aangenomen) | Postgres-adapter is de fix |
| Geen webhook bij pending | Laag | Notificatie-laag |

## 5. Conclusie

**Status: PRODUCTION-READY V4.** Alle twaalf fail-closed tests slagen. De backend-kern is tamper-evident, multi-tenant, meetbaar en persistent. Resterende items (HSM, QES, webhooks) zijn operationele upgrades, geen beveiligingslekken.

---
*Gegenereerd door AstraCore Audit Engine V4 — 2026-12-06*
