# AstraCore Universal Gate — Specificatie V3

## Doel
Universele mens-in-de-lus gate voor alle autonome AI-acties: LLM-calls, bestandsoperaties, deployments, betalingen, e-mails, API-mutaties, database-writes en systeemcommando's. Fail-closed, tamper-evident, eIDAS-aligned, persistent.

## Architectuur (laagvolgorde)

1. **canon/policy.json** — configureerbare beleidsregels.
2. **runtime/policyEngine.js** — evalueert elke actie tegen canon; default blokkeert.
3. **runtime/modelGateway.js** — OpenAI-compatible gateway-client met Zod, AbortController, max_tokens, request-id's.
4. **runtime/universalApprovalEngine.js (V3)** — 9 actiecategorieën, risicomatrix, rate limiting, expiry-cleanup, payload-integriteit (SHA256), execute-if-approved met resultaat-hash, **file-persistent store (JSONL replay bij startup)**, **idempotency keys voor replay-bescherming**, atomaire persist per statuswijziging.
5. **runtime/audit.js** — append-only JSONL, hash-chain (prev_hash), Ed25519 per entry, verifyChain, public-key endpoint.
6. **runtime/complianceSeal.js (V3)** — sector-bundels (BIV 10jr, beroepsgeheim 5jr, GDPR 3jr) met **legal_basis per sector**, artifact-presence-check, **missing_artifacts + compliance_gap flag**, seal-chain, summary-stats, optionele keten-verificatie.
7. **routes/controlled-run.routes.js** — execute, SSE-stream (policy-recheck + disconnect), kill.
8. **routes/control-room.routes.js** — models, policy-preview, cost-estimate, canon, audit-query, audit-verify, public-key.
9. **src/ControlRoom.jsx** — React UI: 13 hooks, loading/error/cost-preview, kill-confirm, dark/light, JSON-validatie, audit-verify, shortcuts, responsive.

## V3-verbeteringen t.o.v. V2

| Verbetering | V2 | V3 |
|-------------|----|----|
| Approval-persistentie | In-memory Map (verlies bij restart) | JSONL-store met replay bij startup |
| Replay-bescherming | Geen | Idempotency keys |
| Import-artefacten | Zero-width-space hacks | Schoon (vervanging blijft als fallback) |
| complianceSeal syntax | `chainCheck valid` (fout) | `chainCheck?.valid` (optionele chaining) |
| Legal basis per sector | Ontbreekt | BIV-2026, Advocatenwet 458, GDPR art. 5/9/30 |
| Compliance-gap detectie | Ontbreekt | `missing_artifacts` + `compliance_gap` boolean |
| Persist bij elke statuswijziging | Alleen bij create | APPROVED/REJECTED/EXECUTED/FAILED/TAMPERED/EXPIRED |

## Beveiligingsgaranties

- Elke audit-entry: ts, id, prev_hash, hash (SHA256), signature (Ed25519).
- Payload-integriteit: hash bij aanmaak = hash bij executie, anders TAMPERED.
- Stream-endpoint hercontroleert policy vóór proxy.
- Client-disconnect annuleert reader + eindigt response.
- Rate limit: 20 requests/minuut per aanvrager.
- Expiry: default 1 uur, configureerbaar 1s–24u.
- Seal-chain: elke compliance-seal koppelt aan vorige seal-hash.
- Idempotency: dubbele requests met dezelfde key geven hetzelfde resultaat.
- Persistentie: approvals overleven process-restart via JSONL-replay.

## Compliance-mapping

| Sector | Retentie | Vereiste artifacts | Audit-focus | Wettelijke basis |
|--------|----------|--------------------|-------------|------------------|
| BIV | 10 jaar | EPC, bodemattest, asbestattest, elek. keuring | GRANTED, EXECUTED, MODEL_EXECUTED | BIV-2026 + GDPR 6(1)(c) |
| Beroepsgeheim | 5 jaar | client-consent, data-minimization-log | GRANTED, REJECTED, EMAIL_SEND | Advocatenwet 458 + GDPR 9(2)(f) |
| GDPR | 3 jaar | processing-register, retention-policy | REQUESTED, GRANTED, EXECUTED, MODEL_FAILED | GDPR 5(2) + 30 |

## Audit-resultaat (V3)

| Controle | Resultaat |
|----------|----------|
| Syntax universalApprovalEngine.js | PASS (na import-fix) |
| Syntax complianceSeal.js | PASS (na `?.`-fix) |
| Persistentie-mechanisme | PASS (JSONL replay) |
| Idempotency | PASS |
| Payload-integriteit | PASS |
| Hash-chain + Ed25519 | PASS |
| Seal-chain | PASS |
| Fail-closed default | PASS |
| Rate limiting | PASS |
| Expiry + cleanup | PASS |

## Resterende roadmap (V4)

- PostgreSQL-backend voor approvals i.p.v. JSONL.
- Prometheus/OpenTelemetry metrics.
- Integratietests + fail-closed test suite.
- eIDAS QES via QTSP voor extern juridisch bewijs.
- Multi-tenant isolatie.
- Hardware security module (HSM) voor Ed25519 private key.
