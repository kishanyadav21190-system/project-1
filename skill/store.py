"""Step 4: Multilingual embeddings, ChromaDB vector store, and JSON video registry.

Embeds transcript chunks with a multilingual sentence-transformers model so
questions in English, Hindi, and Hinglish match semantically, persists vectors
on disk with ChromaDB, and keeps a simple JSON registry of processed videos.
"""

from datetime import datetime
import json
from threading import Event, Lock, Thread
from typing import TYPE_CHECKING, Any

import config
from chunking import TranscriptChunk
import timings
import ui

if TYPE_CHECKING:
    import chromadb
    from sentence_transformers import SentenceTransformer


class StoreError(Exception):
    """Friendly error raised when embedding, ChromaDB, or registry I/O fails."""


_EMBEDDER_CACHE: dict[str, Any] = {}
_CHROMA_CLIENT: Any = None
_WARMUP_LOCK = Lock()
_WARMUP_THREAD: Thread | None = None
_WARMUP_DONE = Event()
_WARMUP_ERROR: Exception | None = None


def _load_embedder_sync() -> "SentenceTransformer":
    """Load and cache the multilingual sentence-transformers model."""
    from sentence_transformers import SentenceTransformer

    model_name = config.EMBEDDING_MODEL_NAME
    if model_name not in _EMBEDDER_CACHE:
        print(f"Loading embedding model '{model_name}'...")
        print("(First run downloads the model once; this may take a moment.)")
        try:
            _EMBEDDER_CACHE[model_name] = SentenceTransformer(model_name)
        except Exception as exc:
            raise StoreError(
                f"Could not load embedding model '{model_name}': {exc}"
            ) from exc
    return _EMBEDDER_CACHE[model_name]


def _warmup_worker() -> None:
    """Background daemon worker that loads and warms up embedder + ChromaDB."""
    global _WARMUP_ERROR
    try:
        embedder = _load_embedder_sync()
        embedder.encode(["warmup"], normalize_embeddings=True)
        _get_collection().count()
    except Exception as exc:
        _WARMUP_ERROR = exc
    finally:
        _WARMUP_DONE.set()


def start_embedder_warmup() -> None:
    """Start loading the embedding model + ChromaDB once in the background."""
    global _WARMUP_THREAD
    with _WARMUP_LOCK:
        if config.EMBEDDING_MODEL_NAME in _EMBEDDER_CACHE or _WARMUP_THREAD is not None:
            return
        _WARMUP_DONE.clear()
        _WARMUP_THREAD = Thread(target=_warmup_worker, daemon=True)
        _WARMUP_THREAD.start()


def ensure_embedder_ready() -> None:
    """Ensure the startup warmup has finished before entering the Q&A loop."""
    if config.EMBEDDING_MODEL_NAME in _EMBEDDER_CACHE:
        return
    with _WARMUP_LOCK:
        started = _WARMUP_THREAD is not None
    if started:
        _WARMUP_DONE.wait()
        if _WARMUP_ERROR is not None:
            raise _WARMUP_ERROR
    else:
        _load_embedder_sync()
        _get_collection()


def _get_embedder() -> "SentenceTransformer":
    """Return the cached SentenceTransformer, waiting for startup warmup if active."""
    ensure_embedder_ready()
    return _EMBEDDER_CACHE[config.EMBEDDING_MODEL_NAME]


def _get_collection() -> "chromadb.Collection":
    """Return the persistent ChromaDB collection lazily."""
    import chromadb

    global _CHROMA_CLIENT
    config.CHROMA_DIR.mkdir(parents=True, exist_ok=True)
    if _CHROMA_CLIENT is None:
        _CHROMA_CLIENT = chromadb.PersistentClient(path=str(config.CHROMA_DIR))
    return _CHROMA_CLIENT.get_or_create_collection(
        name=config.CHROMA_COLLECTION_NAME,
        metadata={"hnsw:space": "cosine"},
    )


def embed_texts(texts: list[str]) -> list[list[float]]:
    """Convert a list of strings into normalized embedding vectors."""
    if not texts:
        return []
    embedder = _get_embedder()
    vectors = embedder.encode(texts, normalize_embeddings=True)
    return vectors.tolist()


@timings.timed_stage("embed")
def store_video_chunks(
    video_id: str,
    chunks: list[TranscriptChunk],
    language: str,
) -> int:
    """Embed and save all transcript chunks for a video in ChromaDB."""
    if not chunks:
        raise StoreError("Cannot store an empty list of transcript chunks.")

    collection = _get_collection()

    # Remove any old chunks for this video_id before saving fresh ones
    existing = collection.get(where={"video_id": video_id})
    if existing and existing.get("ids"):
        collection.delete(where={"video_id": video_id})

    documents = [chunk.text for chunk in chunks]
    with ui.stage_spinner(f"Embedding & storing {len(documents)} chunks"):
        embeddings = embed_texts(documents)

        ids = [f"{video_id}_chunk_{chunk.index}" for chunk in chunks]
        metadatas = [
            {
                "video_id": video_id,
                "start": float(chunk.start),
                "end": float(chunk.end),
                "language": language,
            }
            for chunk in chunks
        ]

        collection.upsert(
            ids=ids,
            documents=documents,
            embeddings=embeddings,
            metadatas=metadatas,
        )
    return len(chunks)


def query_video_chunks(
    video_id: str,
    question: str,
    top_k: int = config.TOP_K,
) -> list[dict[str, Any]]:
    """Retrieve the top-k most relevant transcript chunks for a question."""
    collection = _get_collection()
    existing = collection.get(where={"video_id": video_id})
    available_count = len(existing.get("ids", [])) if existing else 0
    if available_count == 0:
        return []

    query_vec = embed_texts([question])
    results = collection.query(
        query_embeddings=query_vec,
        n_results=min(top_k, available_count),
        where={"video_id": video_id},
        include=["documents", "metadatas", "distances"],
    )

    docs = results.get("documents", [[]])[0]
    metas = results.get("metadatas", [[]])[0]
    dists = results.get("distances", [[]])[0]

    matches: list[dict[str, Any]] = []
    for doc, meta, dist in zip(docs, metas, dists):
        matches.append(
            {
                "text": doc,
                "start": float(meta.get("start", 0.0)),
                "end": float(meta.get("end", 0.0)),
                "language": str(meta.get("language", "")),
                "distance": float(dist),
            }
        )
    return matches


# ---------------------------------------------------------------------------
# Simple JSON Registry for Saved Videos
# ---------------------------------------------------------------------------


def load_registry() -> dict[str, dict[str, Any]]:
    """Load the saved-videos dictionary from data/videos.json."""
    if not config.REGISTRY_PATH.exists():
        return {}
    try:
        raw = config.REGISTRY_PATH.read_text(encoding="utf-8").strip()
        if not raw:
            return {}
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except (json.JSONDecodeError, OSError) as exc:
        raise StoreError(f"Could not read saved videos file: {exc}") from exc


def save_registry(registry: dict[str, dict[str, Any]]) -> None:
    """Write the saved-videos dictionary to data/videos.json."""
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.REGISTRY_PATH.write_text(
        json.dumps(registry, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )


def get_video_record(video_id: str) -> dict[str, Any] | None:
    """Return a single saved video record by video_id, or None if not found."""
    return load_registry().get(video_id)


def list_video_records() -> list[dict[str, Any]]:
    """Return all saved videos sorted newest first."""
    records = list(load_registry().values())
    records.sort(key=lambda item: item.get("date_added", ""), reverse=True)
    return records


def save_video_record(
    video_id: str,
    title: str,
    source: str,
    is_url: bool,
    youtube_url: str | None,
    duration: float,
    language: str,
    transcript: str,
    insights: dict[str, Any] | None = None,
    frame_descriptions: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Save or update a processed video in the JSON registry."""
    registry = load_registry()
    record = {
        "video_id": video_id,
        "title": title,
        "source": source,
        "is_url": is_url,
        "youtube_url": youtube_url,
        "duration": duration,
        "language": language,
        "date_added": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "transcript": transcript,
        "frame_descriptions": frame_descriptions or [],
        "insights": insights,
    }
    registry[video_id] = record
    save_registry(registry)
    return record


def update_video_insights(video_id: str, insights: dict[str, Any]) -> None:
    """Attach generated insights to an existing video record."""
    registry = load_registry()
    if video_id not in registry:
        raise StoreError(f"Video '{video_id}' is not in the saved registry.")
    registry[video_id]["insights"] = insights
    save_registry(registry)
