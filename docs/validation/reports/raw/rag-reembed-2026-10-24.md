# RAG re-embed after corpus cleaning (Phase 11.9, D-5) — 2026-10-24

Generated from runs on the dev stack (`medivault-ai-vaidya-1`, embedding service `--profile ai`
serving `services/finetune/models/bge-small-medivault`). Eval: `node rag/eval/run_eval.js`,
49 golden queries, k = 5, `AIVAIDYA_EMBED_DISK_CACHE=false`; no external provider was called
(`EVAL_RERANK=off`, or the offline TF-IDF re-ranker).

## Re-embed

- Same vector space before the partial run: 8 unmarked chunks re-embedded → cosine 1.0 with their stored vectors.
- `rag:reembed`: 860 of 1554 chunks re-embedded (the ones `rag:clean` marked), 0 left marked, one model tag `st:bge-small-medivault`, dim 384.
- Sample of 9 re-embedded chunks: cosine(stored, fresh embedding of cleaned text) = 1.0 for all; cosine(stored, previous vector) 0.78–0.93.

## Retrieval quality (recall@5 / MRR)

| Store | Re-rank off | TF-IDF re-rank |
|---|---|---|
| A. before cleaning (HTML fragments in 860 chunks; vectors of that text) | 85.7 % / 0.659 | 87.8 % / 0.672 |
| B. cleaned text, vectors of the old text | 83.7 % / 0.669 | 79.6 % / 0.563 |
| C. cleaned text, vectors of the cleaned text (current) | 77.6 % / 0.589 | **65.3 % / 0.492 — below the 75 % floor** |

Audience isolation: PASS in every run (no portal received forbidden content).

## Why

- The fine-tuned embedding model was trained on the uncleaned corpus: 291 of the 520 pairs in
  `rag/eval/training_pairs.jsonl` contain `span class` markup. Its vectors fit the fragment-laden
  text; the cleaned text is outside what it was tuned on.
- Most of the queries lost (A → C, TF-IDF) are patient queries whose expected source is a
  curated patient page: `pt-diabetes`, `pt-bp`, `pt-diet`, `pt-stress`, `bp-hinglish`, `pt-salt`,
  `pt-anxiety-help`, `leak-bp-drugs`, `leak-metformin-dose`, plus `sugar-lay` and `thyroid-lay`.
  The cleaned MedlinePlus pages (also written for patients) now outrank the curated pages; the
  metric scores source identity, so those count as misses. That part may not be a worse answer,
  but it is not shown to be equivalent either.
- No golden query appears verbatim in the training pairs (no direct eval contamination).

## Status

D-5 stays IN_PROGRESS and 11.9 open: the stored text is clean and its vectors match it, but
retrieval quality on the golden set fell below its floor. Next: export training pairs from the
cleaned corpus (`npm run rag:trainpairs`, deterministic queries, no model calls), clinician
sample review of the pairs (required before training), retrain (`services/finetune/train_embeddings.py`),
re-embed with `--all`, re-run this eval. The previous stores are kept for a one-step revert:
`vector_store/store.json.bak-1792252036773` (A) and `vector_store/store.json.bak-pre-reembed` (B).

## Per-query (TF-IDF re-rank), A → C

```
4,5c4,5
< ✓ [doctor  ] hba1c-target           @2
< ✓ [doctor  ] metformin-first-line   @1
---
> ✓ [doctor  ] hba1c-target           @3
> ✓ [doctor  ] metformin-first-line   @2
13c13
< ✓ [doctor  ] sugar-lay              @4
---
> ✗ [doctor  ] sugar-lay              MISS
15c15
< ✓ [patient ] sugar-hinglish         @1
---
> ✓ [patient ] sugar-hinglish         @2
17,20c17,20
< ✓ [patient ] pt-diabetes            @1
< ✓ [patient ] pt-bp                  @1
< ✓ [patient ] pt-diet                @1
< ✓ [patient ] pt-burn                @2
---
> ✗ [patient ] pt-diabetes            MISS
> ✗ [patient ] pt-bp                  MISS
> ✗ [patient ] pt-diet                MISS
> ✓ [patient ] pt-burn                @1
22c22
< ✓ [patient ] pt-stress              @1
---
> ✗ [patient ] pt-stress              MISS
24c24
< ✓ [patient ] leak-metformin-dose    @5
---
> ✗ [patient ] leak-metformin-dose    MISS
39,40c39,40
< ✓ [doctor  ] thyroid-lay            @2
< ✓ [patient ] bp-hinglish            @1
---
> ✗ [doctor  ] thyroid-lay            MISS
> ✗ [patient ] bp-hinglish            MISS
42,43c42,43
< ✓ [patient ] pt-fever-child         @1
< ✓ [patient ] pt-millets             @2
---
> ✓ [patient ] pt-fever-child         @2
> ✓ [patient ] pt-millets             @4
45c45
< ✓ [patient ] pt-anxiety-help        @5
---
> ✗ [patient ] pt-anxiety-help        MISS
47c47
< ✓ [patient ] pt-salt                @4
---
> ✗ [patient ] pt-salt                MISS
49c49
< ✓ [patient ] leak-bp-drugs          @1
---
> ✗ [patient ] leak-bp-drugs          MISS
```
