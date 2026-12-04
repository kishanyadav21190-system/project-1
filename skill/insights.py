"""Step 5: One-time video insights generation using Google Gemini.

Generates a summary, key concepts, and 5-8 suggested doubts/questions in the
video's language, then saves them to the JSON registry so they are never
regenerated on future runs. Also provides the shared Gemini client helper.
"""

from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Iterator

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel, Field

import config
import store
import timings


class GeminiError(Exception):
    """Friendly error raised when Gemini configuration or API calls fail."""


class VideoInsightsSchema(BaseModel):
    """Structured output schema enforced on Gemini's insights response."""

    summary: str = Field(description="Concise 3-5 sentence summary of the video.")
    key_concepts: list[str] = Field(
        description="3 to 6 key concepts, ideas, or steps covered in the video."
    )
    suggested_doubts: list[str] = Field(
        description="5 to 8 thoughtful doubts or questions a viewer might ask."
    )


def get_gemini_client() -> genai.Client:
    """Create a Google Gen AI client using GEMINI_API_KEY from .env."""
    key = config.GEMINI_API_KEY
    if not key or key == "your_gemini_api_key_here":
        raise GeminiError(
            "GEMINI_API_KEY is missing. Please copy .env.example to .env and "
            "add your Google AI Studio API key."
        )
    return genai.Client(
        api_key=key,
        http_options=types.HttpOptions(
            retry_options=types.HttpRetryOptions(
                attempts=3,
                initial_delay=0.5,
                max_delay=2.0,
            )
        ),
    )


def friendly_gemini_error(exc: Exception) -> GeminiError:
    """Convert raw Gemini SDK/network exceptions into clear user messages."""
    if isinstance(exc, GeminiError):
        return exc

    msg = str(exc).lower()
    if isinstance(exc, genai_errors.APIError):
        if exc.code == 401 or "api_key" in msg or "api key" in msg:
            return GeminiError(
                "Gemini rejected the API key. Double-check GEMINI_API_KEY in your .env file."
            )
        if exc.code == 403:
            return GeminiError(
                "Gemini access was forbidden (403). Check your API key permissions or network proxy."
            )
        if exc.code == 429 or "quota" in msg or "rate" in msg or "resource_exhausted" in msg:
            return GeminiError(
                "Gemini free-tier rate limit reached. Please wait a few seconds and try again."
            )
        if exc.code == 503 or "unavailable" in msg or "high demand" in msg:
            return GeminiError(
                "Gemini is temporarily busy due to high demand. Please try again in a moment."
            )
        return GeminiError(f"Gemini API error ({exc.code}): {exc.message}")

    if any(word in msg for word in ("connect", "timeout", "nodename", "getaddrinfo", "network")):
        return GeminiError(
            "Could not reach Gemini. Please check your internet connection and try again."
        )

    return GeminiError(f"Unexpected Gemini error: {exc}")


_ACTIVE_MODEL: str | None = None


def call_gemini(
    contents: Any,
    generation_config: types.GenerateContentConfig | None = None,
    primary_model: str | None = None,
) -> types.GenerateContentResponse:
    """Call Gemini using primary_model (or config.GEMINI_MODEL) with 503 fallback."""
    global _ACTIVE_MODEL
    client = get_gemini_client()

    target_primary = primary_model or config.GEMINI_MODEL
    # Start with the model that worked most recently in this session if it matches
    first_choice = _ACTIVE_MODEL or target_primary
    models_to_try = [first_choice]
    for candidate in [target_primary, *config.GEMINI_FALLBACK_MODELS]:
        if candidate and candidate not in models_to_try:
            models_to_try.append(candidate)

    last_exc: Exception | None = None
    for idx, model_name in enumerate(models_to_try):
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=generation_config,
            )
            _ACTIVE_MODEL = model_name
            return response
        except genai_errors.APIError as exc:
            last_exc = exc
            has_next = idx < len(models_to_try) - 1
            if exc.code in (404, 503) and has_next:
                print(
                    f"Model '{model_name}' unavailable ({exc.code}); "
                    f"retrying with '{models_to_try[idx + 1]}'..."
                )
                continue
            raise friendly_gemini_error(exc) from exc
        except Exception as exc:
            raise friendly_gemini_error(exc) from exc

    raise friendly_gemini_error(last_exc or RuntimeError("Gemini call failed"))


def stream_gemini(
    contents: Any,
    generation_config: types.GenerateContentConfig | None = None,
    primary_model: str | None = None,
) -> Iterator[str]:
    """Stream text chunks from Gemini with automatic 404/503 fallback."""
    global _ACTIVE_MODEL
    client = get_gemini_client()

    target_primary = primary_model or config.GEMINI_MODEL
    first_choice = _ACTIVE_MODEL or target_primary
    models_to_try = [first_choice]
    for candidate in [target_primary, *config.GEMINI_FALLBACK_MODELS]:
        if candidate and candidate not in models_to_try:
            models_to_try.append(candidate)

    last_exc: Exception | None = None
    for idx, model_name in enumerate(models_to_try):
        yielded_any = False
        try:
            for chunk in client.models.generate_content_stream(
                model=model_name,
                contents=contents,
                config=generation_config,
            ):
                txt = getattr(chunk, "text", None) or ""
                if txt:
                    yielded_any = True
                    yield txt
            _ACTIVE_MODEL = model_name
            return
        except genai_errors.APIError as exc:
            last_exc = exc
            has_next = idx < len(models_to_try) - 1
            if not yielded_any and exc.code in (404, 503) and has_next:
                print(
                    f"Model '{model_name}' unavailable ({exc.code}); "
                    f"retrying with '{models_to_try[idx + 1]}'..."
                )
                continue
            raise friendly_gemini_error(exc) from exc
        except Exception as exc:
            raise friendly_gemini_error(exc) from exc

    raise friendly_gemini_error(last_exc or RuntimeError("Gemini stream failed"))


@timings.timed_stage("summary")
def generate_insights(title: str, transcript: str, language: str) -> dict[str, Any]:
    """Call Gemini once to produce summary, key concepts, and 5-8 doubts."""
    if not transcript.strip():
        raise GeminiError("Cannot generate insights from an empty transcript.")

    prompt = (
        "You are a helpful study assistant analyzing a video's speech transcript "
        "and/or visual frame descriptions.\n"
        f"Video title: {title}\n"
        f"Detected language code: {language}\n\n"
        "Instructions:\n"
        "1. Write ONLY from the video content below—do not invent facts not in the video.\n"
        "2. Respond in the SAME language and script style as the transcript "
        "(for example: English if English, Roman-script Hinglish if Hinglish, "
        "or Hindi if Devanagari Hindi).\n"
        "3. Provide:\n"
        "   - summary: a clear 3-5 sentence overview\n"
        "   - key_concepts: 3 to 6 concise key concepts or steps\n"
        "   - suggested_doubts: 5 to 8 questions that CAN be directly answered from the provided content above\n\n"
        f"Transcript:\n{transcript}"
    )

    response = call_gemini(
        contents=prompt,
        generation_config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=VideoInsightsSchema,
            temperature=0.3,
        ),
    )

    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, VideoInsightsSchema):
        data = parsed.model_dump()
    else:
        raise GeminiError("Gemini returned an unexpected format for insights.")

    data["summary"] = str(data.get("summary", "")).strip()
    data["key_concepts"] = [
        str(c).strip() for c in data.get("key_concepts", []) if str(c).strip()
    ]
    data["suggested_doubts"] = [
        str(d).strip() for d in data.get("suggested_doubts", []) if str(d).strip()
    ][:8]
    return data


def get_or_generate_insights(
    video_id: str,
    title: str,
    transcript: str,
    language: str,
) -> dict[str, Any]:
    """Load saved insights if already generated, otherwise generate and save them."""
    record = store.get_video_record(video_id)
    if record and record.get("insights"):
        return record["insights"]

    print("Generating video insights with Gemini (one-time)...")
    insights = generate_insights(title=title, transcript=transcript, language=language)
    if record:
        store.update_video_insights(video_id, insights)
    return insights


def format_insights(insights: dict[str, Any]) -> str:
    """Format summary, key concepts, and suggested doubts for terminal display."""
    lines = ["\n--- Video Summary ---", insights.get("summary", "(No summary)")]

    concepts = insights.get("key_concepts", [])
    if concepts:
        lines.append("\n--- Key Concepts ---")
        for item in concepts:
            lines.append(f"  * {item}")

    doubts = insights.get("suggested_doubts", [])
    if doubts:
        lines.append("\n--- Suggested Doubts / Questions ---")
        for idx, doubt in enumerate(doubts, start=1):
            lines.append(f"  {idx}. {doubt}")

    return "\n".join(lines)


def format_doubts(insights: dict[str, Any]) -> str:
    """Format just the suggested doubts list for the /doubts command."""
    doubts = insights.get("suggested_doubts", [])
    if not doubts:
        return "\nNo suggested doubts available for this video."
    lines = ["\n--- Suggested Doubts / Questions ---"]
    for idx, doubt in enumerate(doubts, start=1):
        lines.append(f"  {idx}. {doubt}")
    return "\n".join(lines)


class BackgroundInsightsTask:
    """Runs one-time insights generation in a background thread."""

    def __init__(
        self,
        video_id: str,
        title: str,
        transcript: str,
        language: str,
        on_complete: Any = None,
    ) -> None:
        self._executor = ThreadPoolExecutor(max_workers=1)
        self._future: Future[dict[str, Any]] = self._executor.submit(
            self._run,
            video_id,
            title,
            transcript,
            language,
            on_complete,
        )

    def _run(
        self,
        video_id: str,
        title: str,
        transcript: str,
        language: str,
        on_complete: Any,
    ) -> dict[str, Any]:
        result = get_or_generate_insights(
            video_id=video_id,
            title=title,
            transcript=transcript,
            language=language,
        )
        if on_complete is not None:
            on_complete(result)
        return result

    def is_ready(self) -> bool:
        """Return True once the background summary has finished (success or error)."""
        return self._future.done()

    def get_result(self, wait: bool = False) -> dict[str, Any] | None:
        """Return insights if ready (or wait for them), raising GeminiError on failure."""
        if not wait and not self._future.done():
            return None
        return self._future.result()

    def shutdown(self, wait: bool = True) -> None:
        """Cleanly close the background worker."""
        self._executor.shutdown(wait=wait)
