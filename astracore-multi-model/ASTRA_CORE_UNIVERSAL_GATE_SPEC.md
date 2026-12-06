# AstraCore Universal Gate & Compliance Seal — Specificatie

## 1. Doel

Uitbreiding van de approval-engine van LLM-only naar **alle autonome acties**.
Elke file-operatie, deployment, betaling, e-mail of database-write passeert
de mens-in-de-lus gate. Fail-closed: default is blokkeren.

## 2. Architectuur

```
Actie-aanvraag → Zod-validatie → Risk-matrix → Policy-engine
       ↓
  AUTO_APPROVED (laag risico, canon-toegestaan)
  PENDING → menselijke goedkeuring → APPROVED / REJECTED / EXPIRED
       ↓
  Payload-integriteitscheck (SHA256) → executor → audit (hash-chain + Ed25519)
```

## 3. Actiecategorieën en risicomatrix

| Categorie | Risico | Auto-toegestaan |
|-----------|--------|-----------------|
| llm_call | low | Ja (indien canon) |
| file_write | medium | Nee |
| file_delete | high | Nee |
| deployment | high | Nee |
| payment | high | Nee |
| email_send | medium | Nee |
| api_mutation | medium | Nee |
| database_write | high | Nee |
| system_command | high | Nee |

## 4. Tamper-bescherming

- Elke approval bevat `payload_hash` (SHA256 van de payload).
- Bij executie wordt de hash herberekend. Mismatch → status `TAMPERED`,
  audit-entry, executie geblokkeerd.
- Verlopen approvals (default 1 uur) worden geweigerd.

## 5. Compliance Seal

Sector-specifieke evidence-bundels met volledige audit-keten:

- **BIV**: 10 jaar bewaartermijn, EPC/bodem/asbest/elektrisch als
  verplichte artifacten. Gericht op approval- en model-events.
- **Beroepsgeheim**: 5 jaar, client-consent + data-minimalisatie.
  Gericht op approvals en e-mail.
- **GDPR**: 3 jaar, verwerkingsregister + retentie. Gericht op alle
  approval-lifecycle-events.

Elke seal bevat: bundle-hash, publieke Ed25519-sleutel, volledige
ketenverificatie en de gefilterde evidence-records.

## 6. API-eindpunten

- `POST /api/controlled-run/approvals` — aanvraag
- `POST /api/controlled-run/approvals/:id/approve` — goedkeuren
- `POST /api/controlled-run/approvals/:id/reject` — afkeuren
- `GET  /api/controlled-run/approvals/pending` — openstaande
- `POST /api/controlled-run/approvals/:id/execute` — uitvoeren
- `POST /api/control/compliance/seal/:sector` — seal genereren
- `GET  /api/control/compliance/sectors` — sectoren

## 7. Rechtspositie

- Intern: volledige non-repudiation via Ed25519.
- Extern juridisch bindend: vereist QES via QTSP (eIDAS).
- De seal-bundel is voorbereid op externe verificatie:
  publieke sleutel + keten + hashes in één exporteerbaar JSON.
