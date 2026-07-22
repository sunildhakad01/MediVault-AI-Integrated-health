# AI-Vaidya — train_embeddings.py | MediVault Platform
# ======================================================
# Contrastive domain fine-tuning of the RAG embedding model (Roadmap Part B,
# priority 2 — the highest ML gain). Trains BAAI/bge-small-en-v1.5 with
# MultipleNegativesRankingLoss on (query, positive, hard_negative) triplets
# exported by `npm run rag:trainpairs`, on the local GPU.
#
#   python train_embeddings.py
#
# Output: services/finetune/models/bge-small-medivault  — point
# AIVAIDYA_ST_MODEL at it and restart the embedding service to serve it.

import json
import math
import os

import torch
from sentence_transformers import SentenceTransformer, InputExample, losses
from torch.utils.data import DataLoader

HERE = os.path.dirname(os.path.abspath(__file__))
PAIRS = os.path.abspath(os.path.join(HERE, "..", "..", "rag", "eval", "training_pairs.jsonl"))
OUT = os.path.join(HERE, "models", "bge-small-medivault")
BASE = os.environ.get("AIVAIDYA_FT_BASE", "BAAI/bge-small-en-v1.5")
EPOCHS = int(os.environ.get("AIVAIDYA_FT_EPOCHS", "4"))
BATCH = int(os.environ.get("AIVAIDYA_FT_BATCH", "16"))


def load_examples():
    examples = []
    with open(PAIRS, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            q, pos = rec.get("query"), rec.get("positive")
            if not q or not pos:
                continue
            negs = rec.get("negatives") or []
            if negs:
                # (query, positive, hard_negative) — MNRL uses in-batch + this negative.
                examples.append(InputExample(texts=[q, pos, negs[0]]))
            else:
                examples.append(InputExample(texts=[q, pos]))
    return examples


def main():
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"[finetune] device={device} base={BASE}")
    if device == "cuda":
        print(f"[finetune] gpu={torch.cuda.get_device_name(0)}")

    examples = load_examples()
    print(f"[finetune] {len(examples)} training examples "
          f"({sum(1 for e in examples if len(e.texts) == 3)} with hard negatives)")
    if len(examples) < 10:
        raise SystemExit("[finetune] too few examples — run: npm run rag:trainpairs")

    model = SentenceTransformer(BASE, device=device)
    loader = DataLoader(examples, shuffle=True, batch_size=BATCH)
    loss = losses.MultipleNegativesRankingLoss(model)
    warmup = math.ceil(len(loader) * EPOCHS * 0.1)

    print(f"[finetune] epochs={EPOCHS} batch={BATCH} steps/epoch={len(loader)} warmup={warmup}")
    model.fit(
        train_objectives=[(loader, loss)],
        epochs=EPOCHS,
        warmup_steps=warmup,
        show_progress_bar=True,
        output_path=OUT,
    )
    model.save(OUT)
    print(f"[finetune] Saved fine-tuned model -> {OUT}")
    print("[finetune] Serve it: set AIVAIDYA_ST_MODEL to this path and restart the embedding service, "
          "then re-ingest (npm run rag:ingest) and re-run the eval (npm run rag:eval).")


if __name__ == "__main__":
    main()
