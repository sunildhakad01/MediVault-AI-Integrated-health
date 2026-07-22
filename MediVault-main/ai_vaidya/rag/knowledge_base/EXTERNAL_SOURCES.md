# AI-Vaidya — External Corpus Sources & Keys (Roadmap Part E)

Which of the 32 categories are **already fetchable now (no key)**, which need a
**free key/registration**, and which are **licensed/paid**. Keyless sources are
implemented in `fetchers/` and run via `node fetch_external.js`. For keyed
sources, obtain the key, put it in `.env.local`, then add a fetcher on the same
pattern.

## ✅ Live now — implemented, keyless (run `node fetch_external.js`)

| Source | Category | Audience | Endpoint | Key |
|---|---|---|---|---|
| **MedlinePlus** | Disease/condition (7) | patient | `wsearch.nlm.nih.gov/ws/query` | none |
| **openFDA drug labels** | Drug info (3) | clinician | `api.fda.gov/drug/label.json` | none (optional `OPENFDA_API_KEY` for higher rate) |
| **ClinicalTrials.gov v2** | Clinical trials (11) | clinician | `clinicaltrials.gov/api/v2/studies` | none |
| **PubMed/MEDLINE** | Literature (9) | clinician | `eutils.ncbi.nlm.nih.gov` | none (optional `NCBI_API_KEY`) |

Optional keys that only *raise rate limits* (not required):
- `OPENFDA_API_KEY` — get at <https://open.fda.gov/apis/authentication/>
- `NCBI_API_KEY` — get in your NCBI account (Settings → API Key Management)

## 🔑 Free, but require registration / API key (provide these)

| Source | Category | What to get | Where |
|---|---|---|---|
| **AIKosh (MeitY/IndiaAI)** | National AI datasets (23), Hospital directory (24) | **AIKosh API key** — register via **National SSO** on the portal, then generate an API key from the toolkit/account; use their **Fetch Dataset List / Fetch Dataset Metadata / Fetch File Download URL** APIs. Open datasets download directly; **restricted** ones need an approval request. | <https://aikosh.indiaai.gov.in> |
| **data.gov.in (OGD India)** | Health statistics (25), schemes (26) | **data.gov.in API key** — register, then copy the key from **My Account**. Set `DATAGOVIN_API_KEY`. | <https://data.gov.in> (key: <https://api.data.gov/signup/>) |
| **WHO ICD-11** | Diagnostic coding (8) | **client_id + client_secret** (OAuth2 client-credentials). Token: `POST icdaccessmanagement.who.int/connect/token` with `scope=icdapi_access`, `grant_type=client_credentials`. Set `ICD_CLIENT_ID` / `ICD_CLIENT_SECRET`. | <https://icd.who.int/icdapi> |
| **LOINC** | Lab codes (5) | Free LOINC account → download the release (bulk). No live API; ingest the release file. | <https://loinc.org> |
| **UMLS / RxNorm bulk** | Ontology (A3) | Free **UMLS licence + API key** (UTS account) for full UMLS/SNOMED subsets. (RxNorm *REST* is already keyless.) | <https://uts.nlm.nih.gov> |
| **ABDM sandbox** | Interoperability (E4, not corpus) | Register as HIP/HIU on the ABDM sandbox → sandbox client credentials (~2–4 week approval). Belongs in the integration layer, **not** the RAG index. | <https://sandbox.abdm.gov.in> |

## 💳 Licensed / paid (never scrape around the licence)

| Source | Category | Note |
|---|---|---|
| **SNOMED CT** | Coding (8), ontology | Free in India via the **NRC (member country)** — obtain an affiliate licence; otherwise paid. |
| **DrugBank** | Drug data (3) | Academic/commercial licence. |
| **NCCN** | Oncology (18) | Licensed guidelines. |
| **BNF** | Drug formulary (3) | Licensed. |
| **DSM-5-TR** | Psychiatry (8) | Licensed (APA). |
| **Cochrane** | Systematic reviews (10) | Subscription (some open). |
| **UpToDate** | Point of care | Subscription. |

## 📥 Bulk-download (free, no API — fetch + checksum + ingest on cadence)

WHO guidelines, ICMR STGs, MoHFW/NHM protocols, IAP/NIS schedules, ICMR-NIN
nutrition, WHO mhGAP, MoHFW/NMC telemedicine guidelines, AYUSH guidelines,
CDSCO device rules, NABH/NABL standards, DPDP Act 2023. These are published as
PDFs — run them through the **Document AI ingestion service**
(`services/ingestion_service`) which extracts headings + tables, then ingest.

## Structured → SQL (not vector search)

HMIS, NFHS, SRS, National Hospital Directory, hospital-quality stats — load into
**PostgreSQL** and serve via text-to-SQL / structured tools (admin analytics),
**not** the vector index. (These mostly come from AIKosh / data.gov.in above.)

---

### How to add a keyed fetcher
1. Put the key in `.env.local` (e.g. `DATAGOVIN_API_KEY=...`).
2. Copy an existing file in `fetchers/` (they all export `fetchDocs()` returning
   `[{ text, metadata }]` with `provenance(...)`).
3. Tag the correct `audience` (patient/clinician/both) and `data_type`.
4. Register it in `fetch_external.js`'s `FETCHERS` map.
5. `node fetch_external.js <yoursource>` → `npm run rag:graph` → `npm run rag:eval`.

### Hard rules (unchanged)
- Patient data **never** enters the shared corpus.
- Every document keeps provenance (`content_sha256`, url, licence, fetched_at).
- Clinician-depth sources are tagged `audience: clinician` so portal policy holds.
