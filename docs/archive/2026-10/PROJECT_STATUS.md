> **SUPERSEDED — see [docs/STATUS.md](../../STATUS.md).** Archived 2026-10-02; kept for history only. Claims in this file are not current.

# MediVault — Full Project Status & Technical Reference

> Last updated: 2026-08-16
> Version: 2.0.0
> Branch verified: `fix/ai-vaidya-rag-pipeline`
> **This revision is based on a live end-to-end run of the platform, not a code read.**
> Every claim in Sections 0–1 was executed against running services on 2026-08-16.

---

## Table of Contents

0. [Live Status (verified 2026-08-16)](#0-live-status-verified-2026-08-16)
1. [Open Defects](#1-open-defects)
2. [Project Vision](#2-project-vision)
3. [Tech Stack](#3-tech-stack)
4. [System Architecture](#4-system-architecture)
5. [Infrastructure & Docker Services](#5-infrastructure--docker-services)
6. [Portal Flows](#6-portal-flows)
7. [Authentication System](#7-authentication-system)
8. [AI-Vaidya Assistant](#8-ai-vaidya-assistant)
9. [Blockchain Layer (Hyperledger Fabric)](#9-blockchain-layer-hyperledger-fabric)
10. [API Surface](#10-api-surface)
11. [Database](#11-database)
12. [Known Gaps & Roadmap](#12-known-gaps--roadmap)

---

## 0. Live Status (verified 2026-08-16)

### 0.1 How this was verified

Docker was **not running** at the start of the check and no application port was
listening — the platform was fully down. It was brought up service by service and
then exercised end to end. Everything below reflects that live run.

### 0.2 Service health

| Service | Port | Status | Evidence |
|---------|------|--------|----------|
| PostgreSQL 15 | 5433 | 🟢 **Healthy** | `pg_isready` → accepting connections |
| Redis 7 | 6379 | 🟢 **Healthy** | `PING` → `PONG`; live cache + blocklist keys |
| Express API | 3002 | 🟢 **Healthy** | `GET /health` → `{"status":"ok","version":"2.0.0"}` |
| Next.js 13.5.11 | 3000 | 🟢 **Healthy** | Compiled clean; all 4 portals return 200 |
| Embedding service (GPU) | 8001 | 🟢 **Healthy** | `BAAI/bge-small-en-v1.5`, CUDA, RTX 4050, 384-dim |
| pgvector | 5434 | ⚪ Stopped | Not required — `VECTOR_DB_TYPE=json` |
| pgAdmin | 5050 | ⚪ Stopped | Optional tooling |
| CouchDB ×2 | 5984/5985 | 🔴 **Down** | Fabric world state |
| Fabric peers ×2, orderer, CAs ×3 | 7050–7056, 8051 | 🔴 **Down** | Exited 7 days ago |

> The API server crash-looped twice on boot because it starts before Postgres is
> accepting connections. It self-recovered on the third attempt. `depends_on` has
> no health-gate — see D-9.

### 0.3 Test results

| Suite | Result |
|-------|--------|
| Backend E2E smoke (`backend/scripts/e2e-smoke.js`) | 🟢 **19 / 19 passed** |
| Backend security suite (`jest`) | 🟢 **13 / 13 passed** |
| RAG retrieval eval (`npm run rag:eval`) | 🟡 recall@5 **91.8%**, top-1 **67.3%**, MRR **0.774** |
| RAG audience isolation | 🟢 **PASS** — no portal received forbidden content |
| Live API sweep (correct paths) | 🟢 All 200 |

The 19-step smoke test covers the security-critical spine and **all of it works**:
consent gating (doctor blocked pre-consent, unblocked post-consent, re-blocked
after revoke), PHI gating on lab reports, drug-safety interaction blocking
(warfarin + aspirin) with explicit override, ratings, ABHA linkage, token
revocation on logout, and the compliance report.

### 0.4 What works, portal by portal

| Area | Status | Notes |
|------|--------|-------|
| Patient portal | 🟢 Working | Profile, appointments, prescriptions, notifications, invoices, medication reminders, lab reports, records vault, consents — all 200 |
| Doctor portal | 🟢 Working | Profile, appointments, availability, patient search, ratings — all 200 |
| Hospital portal | 🟢 Working | Dashboard renders; beds/wards API 200 |
| Admin portal | 🟢 Working | Renders; 2FA login flow completes end to end |
| Auth (patient/doctor PIN) | 🟢 Working | Login → JWT + refresh; revocation enforced via Redis blocklist |
| Auth (admin 2FA) | 🟢 Working | Password → OTP → JWT, verified live |
| Consent engine | 🟢 Working | Postgres-backed, grant/check/revoke all enforced |
| Drug-safety gate | 🟢 Working | Blocks interacting prescriptions, honours override |
| Semantic cache | 🟢 Working | 9.27s → 0.013s on repeat (**but mislabelled** — see D-6) |
| Text-to-SQL engine | 🟢 Working | Correct SQL + rows standalone (**route unreachable** — see D-4) |
| **AI-Vaidya (patient)** | 🟢 **Working** | Full RAG answer, 5 citations, audience-partitioned, 13.2s cold |
| **AI-Vaidya (doctor/hospital)** | 🔴 **Broken** | ~50% of legitimate clinical queries refused — see **D-1** |
| AI-Vaidya audit trail | 🔴 **Broken** | Nothing is persisted anywhere — see **D-3** |
| Primary LLM (Gemini) | 🔴 **Dead** | Model decommissioned; all traffic on fallback — see **D-2** |
| Blockchain (Fabric) | 🔴 Down | Network stopped; queue holds permanently-failed writes |

### 0.5 Data volumes

| Table | Rows |
|-------|------|
| users | 11 (3 patient, 4 doctor, 2 hospital_admin, 2 admin) |
| patients / doctors / hospitals | 3 / 4 / 2 |
| appointments / prescriptions | 4 / 7 |
| consents | 1 |
| specializations | 26 |
| aikosh_national_hospital_directory | 7 (Tamil Nadu 5, Delhi 2) |
| RAG corpus (`vector_store/store.json`) | 1,554 chunks, 384-dim |

---

## 1. Open Defects

Ordered by severity. Each was reproduced live.

### 🔴 D-1 — Doctor & hospital portals refuse ~50% of legitimate clinical queries

**The single most user-visible defect.** A doctor asking a normal clinical
question gets: *"I'm not able to help with that in this section."*

Reproduced live: `"Metformin dosing and contraindications in CKD stage 3"` as an
authenticated doctor → `blocked: true`.

Sampled across portals, **5 of 9** legitimate queries were refused:

| Portal | Query | Classified as | Result |
|--------|-------|--------------|--------|
| patient | Explain my latest blood test report | `lab_interpretation` | 🔴 BLOCK |
| doctor | Metformin dosing and contraindications in CKD stage 3 | `drug_info_general` | 🔴 BLOCK |
| doctor | What does the guideline say about managing hypertension? | `health_education` | 🔴 BLOCK |
| doctor | Explain the pathophysiology of heart failure | `health_education` | 🔴 BLOCK |
| hospital | What is the protocol for sepsis management? | `health_education` | 🔴 BLOCK |

**Root cause — the portal allowlists are not hierarchical.** The doctor allowlist
is missing all seven patient-tier intents:

```
general_medicine_query, symptom_guidance, own_record_analysis,
medication_guidance, lifestyle_advice, health_education, drug_info_general
```

So when the Groq classifier assigns a *general* intent to a doctor's question,
`checkIntentAllowed` rejects it. This blocks **de-escalation**, which the policy
never intended to prevent — the policy exists to stop patients reaching clinical
tiers, not to stop doctors asking general questions.

Two compounding factors:

1. The Groq prompt lists all 30 intents but is **never told which portal** it is
   classifying for, so it freely returns patient-tier intents for doctor queries.
   This makes the failure **intermittent** — the same query can pass or fail
   between runs.
2. The heuristic fallback path (`buildFallbackClassification`) *has* a remap guard
   that reassigns a disallowed intent to the portal default. **The LLM path has no
   such guard** — `validateClassification` even coerces unknown intents to
   `general_medicine_query`, which is blocked on every clinical portal.

Patient portal is affected too: its own suggested prompt *"Explain my latest blood
test report"* classifies as `lab_interpretation`, which is absent from the patient
allowlist.

**Files:** [ai_vaidya/core/intent_classifier.js:227-235](ai_vaidya/core/intent_classifier.js#L227-L235) (`checkIntentAllowed`),
[ai_vaidya/core/intent_classifier.js:186-196](ai_vaidya/core/intent_classifier.js#L186-L196) (`validateClassification`),
[ai_vaidya/config/portal_policies.js](ai_vaidya/config/portal_policies.js) (allowlists)

**Fix direction:** make allowlists hierarchical (doctor ⊇ patient), apply the
existing fallback remap guard to the LLM path as well, and pass the portal's
permitted intents into the Groq prompt.

---

### 🔴 D-2 — Configured primary LLM has been decommissioned

`AIVAIDYA_PRIMARY_MODEL=gemini-2.0-flash` returns:

```
Gemini 404: "This model models/gemini-2.0-flash is no longer available."
```

Every AI-Vaidya call silently falls through to `llama-3.3-70b-versatile` on Groq.
Answers are still produced, so this is invisible in normal use — but **the entire
primary tier is gone and 100% of traffic now rides the fallback**, which was
itself returning HTTP 429 rate-limit errors during this check. There is no
headroom left below it.

Models currently available on the key: `gemini-2.5-flash`, `gemini-flash-latest`,
`gemini-3.5-flash`, `gemini-flash-lite-latest`.

**Files:** [.env.local:39](.env.local#L39), [ai_vaidya/core/llm_client.js:19](ai_vaidya/core/llm_client.js#L19)

---

### 🔴 D-3 — AI-Vaidya audit trail persists nothing

The platform documents a tamper-evident audit log for every AI query. In practice
**no AI-Vaidya query is recorded anywhere durable.** Three independent breaks:

1. `audit_logger` POSTs to `${NEXT_PUBLIC_API_URL}/api/ai-vaidya/audit` — which
   resolves to Express on **:3002**. Express mounts **no** `ai-vaidya` routes, so
   every write returns **404**. Confirmed in the live log:
   `[audit_logger] Backend write failed: 404`.
2. The real handler lives on Next.js **:3000** and is itself an **in-memory array**
   with a `// PRODUCTION EXAMPLE` comment where the DB write should be.
3. There is **no `ai_vaidya_audit_logs` table** in Postgres at all.

So entries land only in a 500-item in-process buffer and vanish on restart. For a
platform whose pitch is healthcare data privacy and auditability, this is a
compliance gap, not just a bug.

**Files:** [ai_vaidya/blockchain/audit_logger.js:6](ai_vaidya/blockchain/audit_logger.js#L6),
[ai_vaidya/blockchain/audit_logger.js:32](ai_vaidya/blockchain/audit_logger.js#L32),
[pages/api/ai-vaidya/audit.js:11](pages/api/ai-vaidya/audit.js#L11)

---

### 🟠 D-4 — Admin text-to-SQL is unreachable (403 for every real admin)

`POST /api/ai-vaidya/admin-analytics` returns
`{"error":"Admin or hospital access required."}` even with a **valid admin JWT
obtained through the full 2FA flow**.

The route verifies tokens using `devAuthStore.verifyJWT` only. Real admins are
issued JWTs by the Express backend, which `devAuthStore` cannot parse — so `user`
is `null` and the role check always fails. `query_handler.js` handles this
correctly by falling back to `GET /api/auth/verify` on the backend; this route has
**no such fallback**.

The engine underneath is fine — called standalone it produced correct SQL and rows:

```sql
SELECT state, COUNT(*) FROM aikosh_national_hospital_directory GROUP BY state LIMIT 100
-- [{"state":"Tamil Nadu","count":"5"},{"state":"Delhi","count":"2"}]
```

This means the most recent feature on the branch ("Wire text-to-SQL into the admin
portal") is **shipped but dead** in the running configuration.

**File:** [pages/api/ai-vaidya/admin-analytics.js:25-29](pages/api/ai-vaidya/admin-analytics.js#L25-L29)

---

### 🟠 D-5 — 52% of the RAG corpus carries HTML fragments in its metadata

**814 of 1,554 chunks (52.4%)** contain literal markup in `source_name`,
`heading_path` and `context_prefix`:

```
"MedlinePlus: span class=\"qt0\" Obesity /span"
```

This is user-visible — those strings are returned as **citation titles** in live
patient answers. Worse, `context_prefix` is part of the **embedded text**, so the
noise is baked into the vectors and dilutes retrieval quality.

Cause: the MedlinePlus fetcher strips angle brackets but keeps the tag body
instead of removing the element. Requires a fetcher fix plus a corpus re-ingest.

---

### 🟡 D-6 — Semantic cache hits are reported as misses

The cache works well — measured **9.27s → 0.013s** (roughly 700× faster) on a
repeated query. But the response still reports `trace.cached: false` and echoes
the **stale** `total_ms` from the original miss (`9244`).

Any hit-rate telemetry or latency dashboard built on `trace` will therefore show a
0% cache hit rate and wildly overstated latency.

---

### 🟡 D-7 — Corpus embedding provenance is mislabelled

All 1,554 chunks are tagged `embedding_model: "st:local-feature-hash-384"`,
implying they were built with the offline feature-hashing fallback rather than the
real model.

**They were not.** Verified by re-embedding stored chunks against the live GPU
service: **cosine similarity = 1.0000**. The vectors are genuinely the fine-tuned
`bge-small-medivault` model and retrieval is unaffected.

This is a provenance/audit defect only — but it is actively misleading, and any
re-embed logic keying off this tag would make the wrong decision.

---

### 🟡 D-8 — Fabric queue holds permanently-failed writes

`fabric_pending_queue` contains entries at `retryCount: 5`, `status: failed`,
dating to May 2026 (`updateHospitalStatus`, `logAccess`), all with
`Broadcast Client ... is not connected`. The network has been down for 7 days.

Consent and audit continue to work against Postgres, so this is not blocking —
but these writes are permanently lost, and the retry worker still runs every 30s
against a dead network.

---

### 🟡 D-9 — API server crash-loops on cold start

`api-server` starts before Postgres accepts connections and dies with
`P1001: Can't reach database server`. It recovered on the third restart, but
`depends_on` needs a `condition: service_healthy` gate.

---

### ⚪ D-10 — Admin 2FA OTP is printed to server logs

`🔑 Admin 2FA OTP for <email>: 166998` appears in plaintext in the API server log.
Intentional for dev (and genuinely useful), but it **must not** reach production —
it fully defeats the second factor for anyone with log access.

---

## 2. Project Vision

MediVault is a **full-stack, Web3-adjacent healthcare data management platform**
built for *Health in Pixels: Startup Hackathon & Cohort 2025*, under the theme
**Health IT Systems & Healthcare Data Privacy**.

**Core mission:** act as a single trusted health data layer connecting patients,
providers and systems — giving patients ownership of their records while enabling
verified, interoperable care workflows.

**Current stage:** functional MVP. Four working portals, a consent-gated data
spine that passes its full security suite, and a multi-agent AI assistant that
works for patients but is materially degraded for clinicians (D-1).

---

## 3. Tech Stack

### Frontend
| Technology | Version | Purpose |
|------------|---------|---------|
| Next.js | 13.5.11 | React framework (pages router) |
| React | 18.2.0 | UI rendering |
| Tailwind CSS | 3.3.x | Styling |
| Axios | 1.7.x | HTTP client |
| TanStack Query | 5.59.x | Server state |
| React Hot Toast | 2.5.x | Notifications |

### Backend
| Technology | Version | Purpose |
|------------|---------|---------|
| Node.js | 18-alpine | Runtime |
| Express.js | 4.x | REST API (port 3002) |
| **Prisma** | **5.22.0** | ORM — *corrected: this project does **not** use Sequelize* |
| PostgreSQL | 15-alpine | Primary database (host port 5433) |
| Redis | 7-alpine | Sessions, token blocklist, semantic cache |
| Socket.IO | 4.8.x | Telemedicine signalling (`/telemed`) |
| PDFKit | 0.15.x | Prescription PDFs |
| Razorpay | 2.9.x | Payments (mock mode — keys unset) |

### AI-Vaidya
| Component | Configured | Actually serving |
|-----------|-----------|------------------|
| Primary LLM | `gemini-2.0-flash` | 🔴 **decommissioned** (D-2) |
| Fallback LLM | `llama-3.3-70b-versatile` (Groq) | 🟢 carrying 100% of traffic |
| Intent classifier | `llama-3.1-8b-instant` (Groq) | 🟢 working (rate-limited at times) |
| Embeddings | fine-tuned `bge-small-medivault`, 384-dim | 🟢 local GPU service :8001 |
| Reranker | `BAAI/bge-reranker` cross-encoder | 🟢 with tfidf fallback |
| Vector store | JSON on disk (1,554 chunks) | 🟢 pgvector available but off |

### Blockchain
| Technology | Purpose |
|------------|---------|
| Hyperledger Fabric 2.x | Permissioned network (currently down) |
| CouchDB 3.3.3 | World state, 2 instances |
| fabric-gateway 1.4.0 | Node SDK |
| Chaincode | `consent`, `audit`, `healthcare` |

---

## 4. System Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│  BROWSER  — Next.js 13.5 (port 3000)                                    │
│  Patient        Doctor         Hospital        Admin                    │
│  pages/patient/ pages/doctor/  pages/hospital/ pages/admin/             │
│         │                                                                │
│  context/AuthContext.js  ←→  utils/api.js                               │
│         │                                                                │
│  pages/api/ai-vaidya/*   → handled in-process by Next.js                │
│  pages/api/[...path].js  → proxies everything else to Express :3002     │
└──────────────────────────┬──────────────────────────────────────────────┘
                           │
                  ┌────────▼─────────┐
                  │ EXPRESS BACKEND  │  backend/src/
                  │ :3002            │  routes/ controllers/ services/
                  │ Prisma ORM       │  21 route modules
                  └────────┬─────────┘
                           │
         ┌─────────────────┼──────────────────┐
         │                 │                  │
   ┌─────▼──────┐   ┌──────▼─────┐   ┌────────▼────────┐
   │ PostgreSQL │   │   Redis    │   │  IPFS (Pinata)  │
   │   :5433    │   │   :6379    │   │  profile assets │
   │ 🟢 healthy │   │ 🟢 healthy │   │                 │
   └────────────┘   └────────────┘   └─────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  AI-VAIDYA                                                              │
│  POST /api/ai-vaidya/query → query_handler.js → orchestrator            │
│     ├─ intent classification (Groq 8B)                                  │
│     ├─ 🔴 portal policy gate  ← blocks ~50% of clinical queries (D-1)   │
│     ├─ RAG: query transform → retrieve → CRAG → rerank                  │
│     │    embeddings: local GPU service :8001 (bge-small, 384-dim)       │
│     │    store: JSON, 1,554 chunks, audience-partitioned                │
│     ├─ semantic cache (Redis, audience-scoped, corpus-versioned)        │
│     ├─ specialist agent → LLM (🔴 Gemini dead → Groq 70B)               │
│     └─ 🔴 audit log → 404, nothing persisted (D-3)                      │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│  BLOCKCHAIN — Hyperledger Fabric          🔴 ENTIRE NETWORK DOWN        │
│  peers ×2, orderer, CAs ×3, CouchDB ×2 — all exited                    │
│  Consent + audit currently served from PostgreSQL instead               │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Infrastructure & Docker Services

**14 services** defined in `docker-compose.yml`:

| Service | Port | Live status |
|---------|------|-------------|
| `postgres` | 5433→5432 | 🟢 healthy |
| `redis` | 6379 | 🟢 healthy |
| `api-server` | 3002 | 🟢 healthy (after 2 crash-loops, D-9) |
| `frontend` | 3000 | ⚪ container stopped — run via `npm run dev` |
| `pgvector` | 5434 | ⚪ stopped (not needed, `VECTOR_DB_TYPE=json`) |
| `pgadmin` | 5050 | ⚪ stopped |
| `couchdb_hospital1` / `couchdb_hospital2` | 5984 / 5985 | 🔴 down |
| `ca-hospital1` / `ca-hospital2` / `ca-orderer` | 7054 / 7055 / 7056 | 🔴 down |
| `orderer.medivault.local` | 7050 | 🔴 down |
| `peer0.hospital1` / `peer0.hospital2` | 7051 / 8051 | 🔴 down |

**Not in compose** — must be started manually, and RAG quality depends on it:

```bash
cd MediVault-main/ai_vaidya/services/embedding_service
python -m uvicorn app:app --host 127.0.0.1 --port 8001 --ws none
```

### Bring-up order that works

```bash
docker compose up -d postgres redis      # wait for healthy
docker compose up -d api-server
# start embedding service (above)
cd MediVault-main && npm run dev
```

---

## 6. Portal Flows

### 6a. Patient Portal
**Entry:** `pages/patient/` — dashboard at `/patient/dashboard`

| Feature | Endpoint | Live |
|---------|----------|------|
| Profile | `GET/PUT /patient/profile` | 🟢 |
| Appointments | `GET /patient/appointments` | 🟢 |
| Prescriptions | `GET /patient/prescriptions` | 🟢 |
| Lab reports | `GET /patient/lab-reports` | 🟢 |
| Medication reminders | CRUD `/patient/medication-reminders` | 🟢 |
| Invoices | `GET /patient/invoices` | 🟢 |
| Notifications | `GET/PUT /patient/notifications` | 🟢 |
| Records vault | `GET /records/patient/:id` | 🟢 |
| Consents | `GET /consents`, `POST /consents`, `PUT /consents/:id/revoke` | 🟢 |
| AI assistant | `POST /api/ai-vaidya/query` | 🟢 (1 suggested prompt blocked, D-1) |

### 6b. Doctor Portal
**Entry:** `pages/doctor/` — dashboard at `/doctor/dashboard`

| Feature | Endpoint | Live |
|---------|----------|------|
| Profile | `GET /doctor/profile`, `PUT /doctor/:id` | 🟢 |
| Appointments | `GET /doctor/:id/appointments` | 🟢 |
| Availability + leave | `GET/PUT /availability/:id` | 🟢 |
| Patients | `GET /doctor/:id/patients` | 🟢 |
| Prescribing | `POST /prescriptions` | 🟢 drug-safety gate enforced |
| Consultation | `/consultations` | 🟢 |
| Patient records | consent-gated | 🟢 blocks correctly pre-consent |
| AI assistant | `POST /api/ai-vaidya/query` | 🔴 **~50% refused (D-1)** |

### 6c. Hospital Admin Portal
Dashboard, doctors, departments, beds/wards, staff, lab, billing, claims,
pharmacy, compliance, notifications. Bed/ward API verified 🟢.
AI assistant affected by D-1.

### 6d. Super Admin Portal
Stats, hospitals, doctors, announcements, audit logs, team, profile, analytics,
revenue, config. Pages render 🟢; 2FA login verified 🟢.
Text-to-SQL analytics 🔴 unreachable (D-4).

---

## 7. Authentication System

| Role | Method | Second factor | Live |
|------|--------|--------------|------|
| Patient | 6-digit PIN | OTP at registration | 🟢 |
| Doctor | 6-digit PIN | OTP + verification | 🟢 |
| Hospital Admin | Password | None | 🟢 |
| Super Admin | Password | **2FA OTP every login** | 🟢 verified end to end |

**Admin 2FA flow (verified):**
```
POST /api/auth/login      → { requires2FA: true, sessionId, tempToken }
POST /api/auth/verify-otp → { jwt, refreshToken }
```

**Token lifecycle:** access JWT 15 min, refresh 7 d, auto-refresh on 401.
Logout writes a `mv:bl:<jti>` blocklist entry to Redis — **verified**: a revoked
token is rejected immediately after logout.

localStorage keys: `mv_token`, `mv_refresh`, `mv_user_type`, `mv_user_id`,
`mv_patient_id`, `mv_doctor_id`, `mv_hospital_id`, `mv_admin_session`.

---

## 8. AI-Vaidya Assistant

### Live behaviour — patient query (verified)

Query: *"What are the common symptoms of type 2 diabetes?"*

```
200 OK · 13.2s cold · confidence 0.65 · retrieval_confidence high
ragUsed: true · blocked: false · urgency normal
stages_ms: { intent 366, retrieval 9234, generation 3467 }
5 citations · all audience "patient" or "both" · disclaimer attached
```

Correct, well-grounded, audience-partitioned, with an honest hedge when the answer
extended past its sources. Repeat of the same query served from cache in **13 ms**.

### Pipeline

```
query_handler.js
  ├─ JWT verify (devAuthStore → falls back to backend /api/auth/verify)
  ├─ rate limit (30/min; 5 files/hour)
  ├─ sanitize + prompt-injection detection
  ├─ patient-scope enforcement (patients pinned to own records)
  ▼
orchestrator
  ├─ intent classification (Groq 8B)
  ├─ 🔴 portal policy gate ................. D-1
  ├─ semantic cache lookup (Redis, audience-scoped)
  ├─ RAG: query transform → retrieve → CRAG → cross-encoder rerank
  ├─ agent: clinical_decision | drug_safety | document_analysis |
  │         monitoring | research | general_health
  ├─ LLM generation (🔴 Gemini dead → Groq 70B) ... D-2
  ├─ safety filter + PII redaction
  └─ 🔴 audit log ......................... D-3
```

### Retrieval quality (measured)

| Metric | Value |
|--------|-------|
| recall@5 | 91.8% |
| top-1 | 67.3% |
| MRR | 0.774 |
| Audience isolation | **PASS** |
| Corpus | 1,554 chunks, 384-dim |

Audience partitioning is the security-relevant property here and it holds: no
portal received content forbidden to it. Remaining misses are concentrated in
paraphrase-heavy queries (`pt-diabetes-signs`, `heart-attack-marker`) and would
likely improve once the metadata contamination in D-5 is cleaned up.

### Portal policies

| Portal | Intent | Live |
|--------|--------|------|
| Patient | Plain language, no diagnosis, always defers to a clinician | 🟢 |
| Doctor | Full clinical detail, dosages, differentials | 🔴 D-1 |
| Hospital | Operational, ward-level, compliance | 🔴 D-1 |
| Admin | Aggregate only, never patient-specific | 🟢 |

### Feature flags (`.env.local`)

| Flag | Value |
|------|-------|
| `AIVAIDYA_ENABLE_RAG` | `true` |
| `AIVAIDYA_ENABLE_CRAG` | `true` |
| `AIVAIDYA_EMBED_PROVIDER` | `st` (local GPU) |
| `AIVAIDYA_RERANK_PROVIDER` | `crossencoder` |
| `VECTOR_DB_TYPE` | `json` |
| `AIVAIDYA_AUDIT_LOGGING` | `true` (⚠️ writes fail — D-3) |
| `AIVAIDYA_FABRIC_ANCHOR` | `false` |

---

## 9. Blockchain Layer (Hyperledger Fabric)

**Status: 🔴 entire network down.** Peers, orderer, all three CAs and both CouchDB
instances have been stopped for 7 days.

```
medivault-network
├── Hospital1MSP  peer0.hospital1:7051  ca:7054  CouchDB:5984   🔴
├── Hospital2MSP  peer0.hospital2:8051  ca:7055  CouchDB:5985   🔴
├── OrdererMSP    orderer:7050          ca:7056                 🔴
└── Channels: medivault-consent · medivault-audit · access-logs · medicalrecords-channel
```

**Impact is contained.** Consent and audit run against PostgreSQL, and the
consent-gating tests pass in full. Fabric is currently an unused tamper-evidence
layer rather than a dependency. Outstanding: the failed-write backlog in D-8.

---

## 10. API Surface

### Express backend — 21 route modules mounted under `/api`

`auth` · `contracts` · `users` · `admin` · `hospital` · `doctor` · `patient` ·
`prescriptions` · `lab` · `invoices` · `availability` · `consultations` ·
`admin/announcements` · `hospital/staff` · `config` · `beds` · `payments` ·
`consents` · `ratings` · `records` · `claims+pharmacy`

### Next.js — only 5 files remain in `pages/api`

The ~90 `devAuthStore` stub routes were **deleted** (session 5); the client talks
to Express directly. What remains:

| File | Purpose | Live |
|------|---------|------|
| `ai-vaidya/query.js` | Main assistant endpoint | 🟢 |
| `ai-vaidya/audit.js` | Audit sink | 🔴 never reached (D-3) |
| `ai-vaidya/stats.js` | Usage stats | — |
| `ai-vaidya/admin-analytics.js` | Text-to-SQL | 🔴 403 (D-4) |
| `[...path].js` | Catch-all proxy → Express :3002 | 🟢 |

> ⚠️ **Trailing slash required.** `next.config.js` sets `trailingSlash`, so
> `POST /api/ai-vaidya/query` returns **308**. Use `/api/ai-vaidya/query/`.

---

## 11. Database

PostgreSQL 15 on host port **5433**, managed by **Prisma 5.22**.

The database contains **two overlapping table sets**:

- **snake_case / camelCase Prisma tables** (owner `medivault`) — **the live set**
- **PascalCase legacy tables** (owner `medivault_user`) — from the pre-Prisma era,
  unused and safe to drop after a backup

Live tables include: `users`, `patients`, `doctors`, `hospitals`, `appointments`,
`prescriptions`, `consents`, `consultation_notes`, `lab_orders`, `lab_reports`,
`invoices`, `notifications`, `medication_reminders`, `otp_logs`,
`login_histories`, `admin_audit_logs`, `beds`, `wards`, `doctor_availability`,
`doctor_leaves`, `doctor_invites`, `hospital_staff`, `hospital_departments`,
`insurance_claims`, `specializations`, `announcements`, `fabric_pending_queue`,
`aikosh_catalog`, `aikosh_national_hospital_directory`.

> **Missing:** `ai_vaidya_audit_logs` — never created (D-3).

---

## 12. Known Gaps & Roadmap

### Recommended order of work

| # | Action | Why |
|---|--------|-----|
| 1 | Make portal allowlists hierarchical + guard the LLM classifier path (**D-1**) | Doctor/hospital AI is half-broken; this is the most visible defect |
| 2 | Repoint `AIVAIDYA_PRIMARY_MODEL` to `gemini-2.5-flash` (**D-2**) | Primary tier is gone; only a rate-limited fallback remains |
| 3 | Point `audit_logger` at Next :3000 **and** persist to Postgres (**D-3**) | Compliance claim is currently unmet |
| 4 | Add backend-JWT fallback to `admin-analytics` (**D-4**) | Ships a feature that cannot be reached |
| 5 | Fix the MedlinePlus fetcher and re-ingest (**D-5**) | 52% of corpus metadata is contaminated, and it is embedded |
| 6 | Set `trace.cached` / `total_ms` on cache hits (**D-6**) | Telemetry currently reads 0% hit rate |
| 7 | Correct `embedding_model` provenance tag (**D-7**) | Misleading audit metadata |
| 8 | Health-gate `api-server` on Postgres (**D-9**) | Removes cold-start crash loop |
| 9 | Gate the OTP debug log behind `NODE_ENV !== 'production'` (**D-10**) | Would defeat 2FA in prod |
| 10 | Restore Fabric or formally defer it (**D-8**) | Decide whether it is in scope for the cohort |

### Non-blocking gaps

| Gap | Notes |
|-----|-------|
| Razorpay in mock mode | Keys unset — payments degrade gracefully |
| Twilio / MSG91 unset | SMS falls back to email OTP |
| ABDM sandbox unset | ABHA linkage passes tests against the stub |
| AIKosh dataset is tiny | 7 hospital rows — limits text-to-SQL usefulness |
| Legacy PascalCase tables | Dead weight; drop after backup |
| pgvector off | JSON store is adequate at 1,554 chunks |

### Roadmap (Cohort Phase)
- [ ] Ethereum L2 deployment alongside Fabric
- [ ] Full ABDM / ABHA integration
- [ ] Emergency break-glass consent override
- [ ] Post-treatment monitoring + proactive drug-interaction alerts
- [ ] Dedicated inference endpoint (> 500 users/day)
- [ ] Clinical pilot with partner hospitals
- [ ] Privacy-preserving anonymised research export
- [ ] React Native mobile app
- [ ] HL7 FHIR compatibility layer
