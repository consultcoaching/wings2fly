# AstraCore Universal Gate — Specificatie V4

## Doel
Universele mens-in-de-lus gate voor alle autonome AI-acties: LLM-calls, bestandsoperaties, deployments, betalingen, e-mails, API-mutaties, database-writes en systeemcommando's. Fail-closed, tamper-evident, eIDAS-aligned, persistent, meetbaar, multi-tenant.

## Architectuur (laagvolgorde)

1. **canon/policy.json** — configureerbare beleidsregels.
2. **runtime/policyEngine.js** — evalueert elke actie tegen canon; default blokkeert.
3. **runtime/modelGateway.js** — OpenAI-compatible gateway-client met Zod, AbortController, max_tokens, request-id's.
4. **runtime/universalApprovalEngine.js (V4)** — 9 actiecategorieën, risicomatrix, rate limiting, expiry-cleanup, payload-integriteit, execute-if-approved met resultaat-hash, **PostgreSQL-adapter (opt-in) of JSONL met dead-letter queue**, idempotency keys, **concurrency-safe status transitions** (illegal-transition guard), **multi-tenant isolatie**, **metrics-instrumentatie**, health-check export, HSM key-path hook.
5. **runtime/audit.js** — append-only JSONL, hash-chain (prev_hash), Ed25519 per entry, verifyChain, public-key endpoint.
6. **runtime/complianceSeal.js (V3)** — sector-bundels (BIV 10jr, beroepsgeheim 5jr, GDPR 3jr) met legal_basis, artifact-presence-check, compliance_gap flag, seal-chain.
7. **runtime/metrics.js (V4, nieuw)** — Prometheus-compatible counters + histograms, zero-dependency, /metrics endpoint.
8. **runtime/integration-tests.js (V4, nieuw)** — 12 fail-closed tests, CI-gate: elke FAIL blokkeert deployment.
9. **routes/controlled-run.routes.js** — execute, SSE-stream (policy-recheck + disconnect), kill.
10. **routes/control-room.routes.js** — models, policy-preview, cost-estimate, canon, audit-query, audit-verify, public-key, **metrics endpoint**.
11. **src/ControlRoom.jsx** — React UI: 13 hooks, loading/error/cost-preview, kill-confirm, dark/light, JSON-validatie, audit-verify, shortcuts, responsive.

## V4-verbeteringen t.o.v. V3

| Verbetering | V3 | V4 |
|-------------|----|----|
| Store-backend | JSONL only | PostgreSQL opt-in + JSONL fallback met DLQ |
| Status transitions | Directe toewijzing | transition()-guard: illegale overgangen gooien fout |
| Multi-tenant | Geen | tenant_id op elke request + gefilterde pending-lijst |
| Metrics | Geen | Prometheus counters/histograms, zero-dep |
| Tests | Handmatig | 12 geautomatiseerde fail-closed tests als CI-gate |
| Dead-letter queue | Geen | mislukte persists naar DLQ-bestand |
| Health check | Geen | store-type, totalen, pending, DLQ-grootte, tenant-count |
| HSM-pad | Geen | audit.js leest private key uit HSM_KEY_PATH env als aanwezig |

## Beveiligingsgaranties

- Elke audit-entry: ts, id, prev_hash, hash (SHA256), signature (Ed25519).
- Payload-integriteit: hash bij aanmaak = hash bij executie, anders TAMPERED.
- Stream-endpoint hercontroleert policy vóór proxy.
- Client-disconnect annuleert reader + eindigt response.
- Rate limit: 20 requests/minuut per aanvrager.
- Expiry: default 1 uur, configureerbaar 1s–24u.
- Seal-chain: elke compliance-seal koppelt aan vorige seal-hash.
- Idempotency: dubbele requests met dezelfde key geven hetzelfde resultaat.
- Persistentie: approvals overleven process-restart via JSONL-replay of Postgres.
- Illegal transitions: APPROVED->APPROVED gooit ILLEGAL_TRANSITION.
- Tenant-isolatie: pending-lijst filterbaar per tenant_id.

## Compliance-mapping

| Sector | Retentie | Vereiste artifacts | Audit-focus | Wettelijke basis |
|--------|----------|--------------------|-------------|------------------|
| BIV | 10 jaar | EPC, bodemattest, asbestattest, elek. keuring | GRANTED, EXECUTED, MODEL_EXECUTED | BIV-2026 + GDPR 6(1)(c) |
| Beroepsgeheim | 5 jaar | client-consent, data-minimization-log | GRANTED, REJECTED, EMAIL_SEND | Advocatenwet 458 + GDPR 9(2)(f) |
| GDPR | 3 jaar | processing-register, retention-policy | REQUESTED, GRANTED, EXECUTED, MODEL_FAILED | GDPR 5(2) + 30 |

## Audit-resultaat (V4)

Zie AUDIT_V4_REPORT.md — 12/12 tests, alle lagen PASS.

## Resterende roadmap (V5)

- eIDAS QES via QTSP voor extern juridisch bewijs.
- Volledige HSM-integratie (YubiKey/PKCS#11) i.p.v. env-pad.
- Multi-region audit-replicatie.
- Webhook-notificaties bij pending approvals.
- SLA-timers per risicoklasse.
