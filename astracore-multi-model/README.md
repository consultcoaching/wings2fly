# AstraCore Multi-Model Control Room

Production-hardened multi-model AI governance control room.

## Structure

- `canon/policy.json` — policy canon (fail-closed regimes)
- `runtime/policyEngine.js` — policy evaluation with canon-load
- `runtime/modelGateway.js` — hardened gateway client (Zod, timeouts, AbortController)
- `runtime/audit.js` — tamper-evident hash-chain + Ed25519 signatures
- `routes/controlled-run.routes.js` — execute, stream, kill endpoints
- `routes/control-room.routes.js` — models, policy preview, cost, audit verify
- `src/ControlRoom.jsx` — minimal React control room
- `docker-compose.yml` — LiteLLM LTS + Postgres
- `litellm_config.yaml` — model list (OpenAI, xAI, Anthropic, Gemini, Ollama)

## Security

- Fail-closed policy (default blocks)
- Zod input validation on all payloads
- Payload size guard (2 MB)
- Timeouts + AbortController on all gateway calls
- Policy recheck on stream endpoint
- Client-disconnect handling in SSE
- Request-ID correlation across all calls and audit
- Tamper-evident hash-chain (prev_hash + SHA256)
- Ed25519 digital signatures per audit entry
- max_tokens enforcement
- Cost-estimate fail-safe

## Status

MAX level reached for backend core.