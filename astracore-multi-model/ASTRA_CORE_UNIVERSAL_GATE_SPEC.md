# AstraCore Universal Gate — Specificatie V2

## Doel
Universele mens-in-de-lus gate voor alle autonome AI-acties: LLM-calls, bestandsoperaties, deployments, betalingen, e-mails, API-mutaties, database-writes en systeemcommando's. Fail-closed, tamper-evident, eIDAS-aligned.

## Architectuur (laagvolgorde)

1. **canon/policy.json** — configureerbare beleidsregels (low_risk_auto, always_manual_default, high_risk_tools_force_approval, max_tools_auto).
2. **runtime/policyEngine.js** — evalueert elke actie tegen canon; default blokkeert.
3. **runtime/modelGateway.js** — OpenAI-compatible gateway-client met Zod-validatie, AbortController-timeouts, max_tokens-enforcement, request-id's.
4. **runtime/universalApprovalEngine.js** — 9 actiecategorieën, risicomatrix, rate limiting, expiry-cleanup, payload-integriteitscheck (SHA256), execute-if-approved met resultaat-hash.
5. **runtime/audit.js** — append-only JSONL, hash-chain (prev_hash), Ed25519-handtekening per entry, verifyChain, public-key endpoint.
6. **runtime/complianceSeal.js** — sector-specifieke evidence-bundels (BIV 10jr, beroepsgeheim 5jr, GDPR 3jr), artifact-presence-check, seal-chain, summary-stats.
7. **routes/controlled-run.routes.js** — execute, SSE-stream (policy-recheck + disconnect-handling), kill.
8. **routes/control-room.routes.js** — models, policy-preview, cost-estimate, canon, audit-query, audit-verify, public-key.
9. **src/ControlRoom.jsx** — React UI: 13 hooks, loading/error/cost-preview, kill-confirm, dark/light, JSON-validatie, audit-verify, shortcuts, responsive.

## Beveiligingsgaranties

- Elke entry: ts, id, prev_hash, hash (SHA256), signature (Ed25519).
- Payload-integriteit: hash bij aanmaak = hash bij executie, anders TAMPERED.
- Stream-endpoint hercontroleert policy vóór proxy.
- Client-disconnect annuleert reader + eindigt response.
- Rate limit: 20 requests/minuut per aanvrager.
- Expiry: default 1 uur, configureerbaar 1s–24u.
- Seal-chain: elke compliance-seal koppelt aan vorige seal-hash.

## Compliance-mapping

| Sector | Retentie | Vereiste artifacts | Audit-focus |
|--------|----------|--------------------|-------------|
| BIV | 10 jaar | EPC, bodemattest, asbestattest, elek. keuring | APPROVAL_GRANTED, EXECUTED, MODEL_EXECUTED |
| Beroepsgeheim | 5 jaar | client-consent, data-minimization-log | APPROVAL_GRANTED, REJECTED, EMAIL_SEND |
| GDPR | 3 jaar | processing-register, retention-policy | REQUESTED, GRANTED, EXECUTED, MODEL_FAILED |

## Wat nog ontbreekt (V3)

- Persistentie van approvals (nu in-memory Map; verlies bij restart).
- Prometheus/OpenTelemetry metrics.
- Integratietests + fail-closed tests.
- eIDAS QES via QTSP voor extern juridisch bewijs.
- Multi-tenant isolatie.
