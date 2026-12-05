"""Milestone 1: Local Vision-Language Model client via Ollama (Qwen3-VL 2B).

Runs completely locally on CPU/iGPU (16 GB RAM, Intel Core i5) using Ollama's
HTTP API (`http://127.0.0.1:11434`). Supports structured JSON schema outputs,
multi-image batching for keyframe understanding, and zero paid cloud dependency.
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
from typing import Any, Iterator, Type, TypeVar

import httpx
from pydantic import BaseModel

TModel = TypeVar("TModel", bound=BaseModel)

DEFAULT_OLLAMA_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
DEFAULT_VLM_MODEL = os.getenv("OLLAMA_VLM_MODEL", "qwen3-vl:2b-instruct")


class LocalVLMError(Exception):
    """Raised when Ollama or the local VLM is unreachable or returns invalid output."""


def get_ollama_config() -> tuple[str, str]:
    base_url = os.getenv("OLLAMA_BASE_URL", DEFAULT_OLLAMA_URL).rstrip("/")
    model = os.getenv("OLLAMA_VLM_MODEL", DEFAULT_VLM_MODEL).strip()
    return base_url, model


def check_ollama_health(model: str | None = None) -> dict[str, Any]:
    """Check whether Ollama is reachable and whether the target VLM model is installed."""
    base_url, default_model = get_ollama_config()
    target_model = model or default_model

    try:
        with httpx.Client(timeout=5.0) as client:
            resp = client.get(f"{base_url}/api/tags")
            if resp.status_code != 200:
                return {
                    "running": False,
                    "model": target_model,
                    "modelInstalled": False,
                    "error": f"Ollama returned HTTP {resp.status_code}",
                }
            payload = resp.json()
    except Exception as exc:
        return {
            "running": False,
            "model": target_model,
            "modelInstalled": False,
            "error": str(exc),
        }

    models = [str(m.get("name", "")) for m in payload.get("models", [])]
    installed = any(
        name == target_model or name.startswith(f"{target_model}:")
        for name in models
    )
    return {
        "running": True,
        "baseUrl": base_url,
        "model": target_model,
        "modelInstalled": installed,
        "availableModels": models,
    }


def warmup_vlm(model: str | None = None) -> bool:
    """Preload the local VLM into RAM so subsequent step checks respond in ~5s."""
    status = ensure_ollama_running(model)
    if not (status.get("running") and status.get("modelInstalled")):
        return False

    base_url, default_model = get_ollama_config()
    target_model = model or default_model
    try:
        with httpx.Client(timeout=90.0) as client:
            resp = client.post(
                f"{base_url}/api/chat",
                json={
                    "model": target_model,
                    "messages": [{"role": "user", "content": "OK"}],
                    "stream": False,
                    "options": {"num_predict": 4, "num_ctx": 256, "num_thread": 8},
                    "keep_alive": "10m",
                },
            )
            return resp.status_code == 200
    except Exception:
        return False


def ensure_ollama_running(model: str | None = None, wait_seconds: float = 15.0) -> dict[str, Any]:
    """Ensure local Ollama server is running; auto-start `ollama serve` if installed."""
    status = check_ollama_health(model)
    if status.get("running"):
        return status

    if os.getenv("OLLAMA_AUTO_START", "true").strip().lower() != "true":
        return status

    candidates = [
        shutil.which("ollama"),
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\ollama.exe"),
    ]
    ollama_exe = next((p for p in candidates if p and Path(p).exists()), None)
    if not ollama_exe:
        return status

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(
        subprocess, "DETACHED_PROCESS", 0
    )
    try:
        subprocess.Popen(
            [ollama_exe, "serve"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=creationflags,
        )
    except Exception:
        return status

    deadline = time.monotonic() + wait_seconds
    while time.monotonic() < deadline:
        time.sleep(0.6)
        status = check_ollama_health(model)
        if status.get("running"):
            return status

    return status


def _encode_image_b64(image_path: Path) -> str:
    return base64.b64encode(image_path.read_bytes()).decode("ascii")


def _extract_json_payload(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        return cleaned[start : end + 1]
    return cleaned


def _example_from_prop(prop: dict[str, Any], defs: dict[str, Any]) -> Any:
    if "$ref" in prop:
        ref_name = prop["$ref"].split("/")[-1]
        return _example_from_object(defs.get(ref_name, {}), defs)
    if "anyOf" in prop:
        for branch in prop["anyOf"]:
            if branch.get("type") != "null":
                return _example_from_prop(branch, defs)
    ptype = prop.get("type", "string")
    if ptype == "integer":
        return 0
    if ptype == "number":
        return 0.0
    if ptype == "boolean":
        return True
    if ptype == "array":
        item_schema = prop.get("items", {})
        return [_example_from_prop(item_schema, defs)]
    if ptype == "object":
        return _example_from_object(prop, defs)
    desc = str(prop.get("description", "")).strip()
    return f"<{desc or 'string'}>"


def _example_from_object(obj_schema: dict[str, Any], defs: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, prop in obj_schema.get("properties", {}).items():
        out[key] = _example_from_prop(prop, defs)
    return out


def _build_json_example(schema: Type[BaseModel]) -> str:
    raw = schema.model_json_schema()
    defs = raw.get("$defs", {})
    return json.dumps(_example_from_object(raw, defs), indent=2)


def chat_structured(
    prompt: str,
    *,
    schema: Type[TModel],
    image_paths: list[Path] | None = None,
    model: str | None = None,
    timeout_seconds: float = 240.0,
    temperature: float = 0.2,
    num_ctx: int = 2048,
    max_tokens: int = 900,
    num_thread: int | None = None,
    compact_prompt: bool = False,
) -> TModel:
    """Call local Ollama `/api/chat` with optional images and strict JSON validation."""
    base_url, default_model = get_ollama_config()
    target_model = model or default_model

    if compact_prompt:
        full_prompt = prompt
    else:
        example_json = _build_json_example(schema)
        full_prompt = (
            f"{prompt}\n\n"
            "Return ONLY a single valid JSON object (not a schema) following this exact structure:\n"
            f"{example_json}"
        )

    message: dict[str, Any] = {
        "role": "user",
        "content": full_prompt,
    }
    if image_paths:
        message["images"] = [_encode_image_b64(p) for p in image_paths]

    options: dict[str, Any] = {
        "temperature": temperature,
        "num_ctx": num_ctx,
        "num_predict": max_tokens,
    }
    if num_thread is not None:
        options["num_thread"] = num_thread

    body: dict[str, Any] = {
        "model": target_model,
        "messages": [message],
        "stream": False,
        "format": "json",
        "options": options,
        "keep_alive": "10m",
    }

    try:
        with httpx.Client(timeout=timeout_seconds) as client:
            resp = client.post(f"{base_url}/api/chat", json=body)
    except Exception as exc:
        raise LocalVLMError(
            f"Could not connect to Ollama at {base_url}. Ensure `ollama serve` is running. ({exc})"
        ) from exc

    if resp.status_code >= 400:
        raise LocalVLMError(
            f"Ollama returned HTTP {resp.status_code}: {resp.text[:300]}"
        )

    data = resp.json()
    msg = data.get("message", {})
    content = str(msg.get("content", "")).strip()
    if not content:
        thinking = str(msg.get("thinking", "")).strip()
        if "{" in thinking and "}" in thinking:
            content = thinking
        else:
            raise LocalVLMError("Ollama returned an empty response.")

    try:
        raw_obj = json.loads(_extract_json_payload(content))
        return schema.model_validate(raw_obj)
    except Exception as exc:
        raise LocalVLMError(
            f"Local VLM output did not match schema: {exc}\nRaw output: {content[:400]}"
        ) from exc


def chat_text(
    prompt: str,
    *,
    image_paths: list[Path] | None = None,
    model: str | None = None,
    timeout_seconds: float = 120.0,
    temperature: float = 0.2,
    max_tokens: int = 600,
) -> str:
    """Call local Ollama `/api/chat` for plain-text Q&A or reasoning."""
    base_url, default_model = get_ollama_config()
    target_model = model or default_model

    message: dict[str, Any] = {"role": "user", "content": prompt}
    if image_paths:
        message["images"] = [_encode_image_b64(p) for p in image_paths]

    body: dict[str, Any] = {
        "model": target_model,
        "messages": [message],
        "stream": False,
        "options": {
            "temperature": temperature,
            "num_predict": max_tokens,
            "num_ctx": 2048,
        },
        "keep_alive": "5m",
    }

    try:
        with httpx.Client(timeout=timeout_seconds) as client:
            resp = client.post(f"{base_url}/api/chat", json=body)
    except Exception as exc:
        raise LocalVLMError(f"Could not connect to Ollama at {base_url}: {exc}") from exc

    if resp.status_code >= 400:
        raise LocalVLMError(f"Ollama returned HTTP {resp.status_code}: {resp.text[:300]}")

    data = resp.json()
    return str(data.get("message", {}).get("content", "")).strip()


def stream_chat_text(
    prompt: str,
    *,
    image_paths: list[Path] | None = None,
    model: str | None = None,
    timeout_seconds: float = 120.0,
    temperature: float = 0.1,
    num_ctx: int = 1024,
    max_tokens: int = 200,
    num_thread: int | None = None,
) -> Iterator[str]:
    """Stream text tokens from local Ollama `/api/chat` for real-time coaching."""
    base_url, default_model = get_ollama_config()
    target_model = model or default_model

    message: dict[str, Any] = {"role": "user", "content": prompt}
    if image_paths:
        message["images"] = [_encode_image_b64(p) for p in image_paths]

    options: dict[str, Any] = {
        "temperature": temperature,
        "num_predict": max_tokens,
        "num_ctx": num_ctx,
    }
    if num_thread is not None:
        options["num_thread"] = num_thread

    body: dict[str, Any] = {
        "model": target_model,
        "messages": [message],
        "stream": True,
        "options": options,
        "keep_alive": "10m",
    }

    try:
        with httpx.Client(timeout=timeout_seconds) as client:
            with client.stream("POST", f"{base_url}/api/chat", json=body) as resp:
                if resp.status_code >= 400:
                    raise LocalVLMError(f"Ollama returned HTTP {resp.status_code}")
                for line in resp.iter_lines():
                    if not line:
                        continue
                    try:
                        chunk_obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    piece = str(chunk_obj.get("message", {}).get("content", ""))
                    if piece:
                        yield piece
                    if chunk_obj.get("done"):
                        break
    except LocalVLMError:
        raise
    except Exception as exc:
        raise LocalVLMError(f"Ollama stream failed: {exc}") from exc
