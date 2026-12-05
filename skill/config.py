"""Central configuration for video-qa.

All paths, model names, and tunable settings live here so you never have to
hunt through the rest of the codebase to change a model or parameter.
"""

import os
from pathlib import Path
import ssl

import certifi
from dotenv import load_dotenv

# On macOS (python.org installer), Python's default SSL cert file may be missing
# unless "Install Certificates.command" was run. Fall back to certifi's CA bundle
# only if no SSL_CERT_FILE is set and the system CA file doesn't exist.
if "SSL_CERT_FILE" not in os.environ:
    _default_ca = ssl.get_default_verify_paths().cafile
    if not _default_ca or not Path(_default_ca).exists():
        os.environ["SSL_CERT_FILE"] = certifi.where()

# Avoid hf-xet connection issues on older macOS or proxied networks
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

# Avoid OpenMP shared-library/thread conflicts when faster-whisper (ctranslate2)
# and sentence-transformers (PyTorch) run in the same Python process on CPU
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

# Project root folder (cross-platform using pathlib.Path)
BASE_DIR: Path = Path(__file__).resolve().parent

# Load environment variables from .env in the project root
load_dotenv(dotenv_path=BASE_DIR / ".env")

# Local storage folders and registry file
DATA_DIR: Path = BASE_DIR / "data"
AUDIO_DIR: Path = DATA_DIR / "audio"
FRAMES_DIR: Path = DATA_DIR / "frames"
CACHE_DIR: Path = DATA_DIR / "cache"
CHROMA_DIR: Path = DATA_DIR / "chroma_db"
REGISTRY_PATH: Path = DATA_DIR / "videos.json"
TIMINGS_LOG_PATH: Path = DATA_DIR / "timings.jsonl"
QUALITY_BASELINE_PATH: Path = DATA_DIR / "quality_baseline.json"

# Optimization feature toggles (set False to disable and compare)
USE_CACHE: bool = True
USE_CAPTIONS: bool = True
WHISPER_VAD_FILTER: bool = True
CAPTION_MIN_WORDS_PER_MINUTE: float = 20.0
PARALLEL: bool = True
BACKGROUND_SUMMARY: bool = True
PRELOAD_EMBEDDER_AT_STARTUP: bool = True
STREAM_ANSWERS: bool = True
USE_RICH_UI: bool = True

# Google Gemini settings (keep model names here, not hard-coded in logic)
GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL: str = "gemini-3.5-flash-lite"
GEMINI_VISION_MODEL: str = "gemini-3.5-flash-lite"
GEMINI_ANSWER_MODEL: str = "gemini-3.5-flash-lite"
GEMINI_FALLBACK_MODELS: list[str] = [
    "gemini-3.6-flash",
    "gemini-3.8-flash",
]

# Visual branch settings (Phase 3 optimizations, switchable)
USE_VISUAL_BRANCH: bool = True
SKIP_VISUAL_WHEN_SPEECH_RICH: bool = True
VISUAL_SKIP_MIN_WPM: float = 50.0
SCENE_DETECTION: bool = True
SCENE_THRESHOLD: float = 0.18
FRAME_MIN_GAP_SECONDS: float = 3.0
FRAME_FALLBACK_GAP_SECONDS: float = 8.0
MAX_FRAMES: int = 24
FRAME_MAX_DIM: int = 512
FRAME_BATCH_SIZE: int = 6
VISION_MAX_WORKERS: int = 2
VIDEO_SAMPLE_FPS: float = 0.5
VIDEO_DOWNLOAD_MAX_HEIGHT: int = 360
VIDEO_INLINE_MAX_MB: float = 15.0

# Speech-to-text (faster-whisper) settings tuned for an 8 GB CPU-only machine
WHISPER_MODEL_SIZE: str = os.getenv("WHISPER_MODEL_SIZE", "base")
WHISPER_DEVICE: str = "cpu"
WHISPER_COMPUTE_TYPE: str = "int8"
WHISPER_CPU_THREADS: int = int(os.getenv("WHISPER_CPU_THREADS", "4"))
WHISPER_BEAM_SIZE: int = int(os.getenv("WHISPER_BEAM_SIZE", "2"))

# Prompt used when Hindi/Hinglish speech is detected so Whisper outputs Roman script
HINGLISH_INITIAL_PROMPT: str = (
    "Yeh video Hinglish mein hai. Hindi aur English dono words Roman script "
    "(English letters) mein likhe gaye hain. Jaise: aaj hum seekhenge ki ye kaise kaam karta hai."
)

# Multilingual embedding model for English, Hindi, and Hinglish search
EMBEDDING_MODEL_NAME: str = "paraphrase-multilingual-MiniLM-L12-v2"

# Vector database (ChromaDB) settings
CHROMA_COLLECTION_NAME: str = "video_transcripts"

# Transcript chunking settings (in seconds)
CHUNK_TARGET_MIN_SECONDS: float = 30.0
CHUNK_TARGET_MAX_SECONDS: float = 45.0
CHUNK_OVERLAP_SECONDS: float = 5.0

# How many transcript chunks to retrieve per question and max answer tokens
TOP_K: int = 3
QA_MAX_OUTPUT_TOKENS: int = 300


def format_timestamp(seconds: float) -> str:
    """Format seconds into MM:SS (or HH:MM:SS for videos >= 1 hour)."""
    total = max(0, int(seconds))
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"
