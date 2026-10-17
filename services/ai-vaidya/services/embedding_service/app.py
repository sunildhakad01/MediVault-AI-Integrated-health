# AI-Vaidya — embedding_service/app.py | MediVault Platform
# ===========================================================
# Local GPU embedding microservice (Roadmap A1/A4). Serves a sentence-transformers
# model on the machine's GPU so RAG embeddings are fast, unlimited, and offline —
# no external API quota. Point AIVAIDYA_ST_MODEL at a fine-tuned checkpoint to
# serve the domain-adapted model (Roadmap Part B).
#
#   pip install -r requirements.txt
#   uvicorn app:app --host 127.0.0.1 --port 8001
#
# The Node pipeline calls this via AIVAIDYA_EMBED_PROVIDER=st + AIVAIDYA_ST_URL.

import os
from typing import List

import torch
from fastapi import FastAPI
from pydantic import BaseModel
from sentence_transformers import SentenceTransformer

MODEL_NAME = os.environ.get("AIVAIDYA_ST_MODEL", "BAAI/bge-small-en-v1.5")
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

app = FastAPI(title="AI-Vaidya Embedding Service")
_model = None


def model() -> SentenceTransformer:
    global _model
    if _model is None:
        _model = SentenceTransformer(MODEL_NAME, device=DEVICE)
    return _model


class EmbedRequest(BaseModel):
    texts: List[str]
    normalize: bool = True


@app.get("/health")
def health():
    m = model()
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "device": DEVICE,
        "gpu": torch.cuda.get_device_name(0) if DEVICE == "cuda" else None,
        "dim": m.get_sentence_embedding_dimension(),
    }


@app.post("/embed")
def embed(req: EmbedRequest):
    vecs = model().encode(
        req.texts,
        normalize_embeddings=req.normalize,
        convert_to_numpy=True,
        batch_size=32,
    )
    return {"embeddings": [v.tolist() for v in vecs], "dim": int(vecs.shape[1]), "model": MODEL_NAME}
