# Path: ai-engine/llm.py
"""The single gateway for every Gemini call in AgenticForge.

Why it exists: every Gemini model has its own free tier quota (some allow only
about 20 requests a day) and any model can answer 429 (quota used up) or 503
(overloaded) at any moment. With every agent pinned to one model, a handful of
requests took the whole platform down until the quota reset. Each call now walks
a chain of models and skips the ones that are exhausted or failing right now.

Optional settings in ai-engine/.env:
    GEMINI_MODELS              comma separated model names, tried in order
    GEMINI_BACKGROUND_MODELS   chain for background jobs (email listener), kept
                               off the primary model so they cannot use up the
                               quota that live users depend on
    GEMINI_TIMEOUT_SECONDS     time limit for one attempt (default 30)
    GEMINI_THINKING_LEVEL      minimal, low, medium or high (default low)
"""
import os
import threading
import time

import httpx
from dotenv import load_dotenv
from google import genai
from google.genai import errors, types

load_dotenv()

DEFAULT_MODELS = "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.6-flash,gemini-3.8-flash"
DEFAULT_BACKGROUND_MODELS = "gemini-3.1-flash-lite,gemini-3.6-flash,gemini-3.8-flash"
EMBEDDING_MODEL = "gemini-embedding-001"

# Stop starting new attempts once a single request has taken this long.
_TOTAL_BUDGET_SECONDS = 75
_MAX_COOLDOWN_SECONDS = 3600
# Google's documented placeholder for tool calls whose signature a model cannot
# verify, for example after switching models in the middle of a conversation.
_PLACEHOLDER_SIGNATURE = b"skip_thought_signature_validator"

_lock = threading.Lock()
_client = None
_resting_until: dict[str, float] = {}


class LLMError(RuntimeError):
    """Gemini cannot be called at all (for example, no API key)."""


class LLMUnavailable(LLMError):
    """Every model in the chain failed. The message is safe to show to users."""


def _model_list(env_name: str, default: str) -> list[str]:
    raw = os.getenv(env_name) or default
    return [name.strip() for name in raw.split(",") if name.strip()]


def chat_models() -> list[str]:
    return _model_list("GEMINI_MODELS", DEFAULT_MODELS)


def background_models() -> list[str]:
    return _model_list("GEMINI_BACKGROUND_MODELS", DEFAULT_BACKGROUND_MODELS)


def _timeout_seconds() -> float:
    try:
        # The API rejects deadlines shorter than 10 seconds.
        return max(10.0, float(os.getenv("GEMINI_TIMEOUT_SECONDS", "30")))
    except ValueError:
        return 30.0


def get_client() -> genai.Client:
    global _client
    with _lock:
        if _client is None:
            api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
            if not api_key:
                raise LLMError("GEMINI_API_KEY is not set. Add it to ai-engine/.env.")
            _client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(timeout=int(_timeout_seconds() * 1000)),
            )
        return _client


def _retry_delay(error: errors.APIError) -> float | None:
    """Reads Google's suggested wait ("retryDelay": "57s") from a 429 response."""
    try:
        for item in error.details["error"]["details"]:
            delay = item.get("retryDelay")
            if delay:
                return float(str(delay).rstrip("s"))
    except (AttributeError, KeyError, TypeError, ValueError):
        pass
    return None


def _rest_seconds(error: Exception) -> float | None:
    """How long to skip a model after this error, or None when trying another
    model cannot help (bad request, bad API key, programming error)."""
    if isinstance(error, errors.APIError):
        if error.code == 429:
            return min(_retry_delay(error) or 60.0, _MAX_COOLDOWN_SECONDS)
        if error.code in (500, 502, 503, 504):
            return 30.0
        if error.code == 404:  # this model is not offered to this API key
            return float(_MAX_COOLDOWN_SECONDS)
        return None
    if isinstance(error, httpx.HTTPError):  # timeouts and network failures
        return 30.0
    return None


def _config_for(model: str, config):
    """Gemini 3 models think before answering. A low level keeps replies quick."""
    level = os.getenv("GEMINI_THINKING_LEVEL", "low").strip()
    if not level or not model.startswith("gemini-3"):
        return config
    thinking = types.ThinkingConfig(thinking_level=level)
    if config is None:
        return types.GenerateContentConfig(thinking_config=thinking)
    if config.thinking_config is not None:
        return config
    return config.model_copy(update={"thinking_config": thinking})


def _with_placeholder_signatures(contents: list) -> list:
    patched = []
    for content in contents:
        if isinstance(content, types.Content) and any(p.function_call for p in content.parts or []):
            content = content.model_copy(deep=True)
            for part in content.parts:
                if part.function_call:
                    part.thought_signature = _PLACEHOLDER_SIGNATURE
        patched.append(content)
    return patched


def _call(client: genai.Client, model: str, contents, config):
    try:
        return client.models.generate_content(model=model, contents=contents, config=_config_for(model, config))
    except errors.APIError as error:
        if error.code == 400 and "thought_signature" in str(error.message) and isinstance(contents, list):
            return client.models.generate_content(
                model=model,
                contents=_with_placeholder_signatures(contents),
                config=_config_for(model, config),
            )
        raise


def generate(contents, config=None, models: list[str] | None = None, prefer: str | None = None):
    """Runs one generate_content request and returns (response, model_used)."""
    chain = list(models or chat_models())
    if prefer in chain:
        chain.remove(prefer)
        chain.insert(0, prefer)

    client = get_client()
    now = time.monotonic()
    with _lock:
        ready = [m for m in chain if _resting_until.get(m, 0) <= now]
        resting = sorted((m for m in chain if m not in ready), key=lambda m: _resting_until[m])

    started = time.monotonic()
    last_error = None
    # Resting models stay at the back of the queue as a last resort.
    for model in ready + resting:
        if last_error is not None and time.monotonic() - started > _TOTAL_BUDGET_SECONDS:
            break
        try:
            response = _call(client, model, contents, config)
        except Exception as error:
            seconds = _rest_seconds(error)
            if seconds is None:
                raise
            with _lock:
                _resting_until[model] = time.monotonic() + seconds
            print(f"[AI] {model} unavailable ({type(error).__name__}: {str(error)[:120]}). Trying the next model.")
            last_error = error
            continue
        with _lock:
            _resting_until.pop(model, None)
        return response, model

    raise LLMUnavailable(
        "The AI service is busy or out of free quota right now. Please try again in a minute."
    ) from last_error


def generate_content(contents, config=None, models: list[str] | None = None):
    """Same shape as client.models.generate_content, without naming a model."""
    response, _ = generate(contents, config=config, models=models)
    return response


def embed_query(text: str) -> list[float]:
    """768 dimension query embedding, matching how the knowledge base was ingested."""
    result = get_client().models.embed_content(
        model=EMBEDDING_MODEL,
        contents=text,
        config=types.EmbedContentConfig(task_type="RETRIEVAL_QUERY"),
    )
    return list(result.embeddings[0].values)[:768]


def model_status() -> list[dict]:
    """Which models are currently being skipped, for the health endpoint."""
    now = time.monotonic()
    with _lock:
        return [
            {"model": m, "resting_seconds": max(0, round(_resting_until.get(m, 0) - now))}
            for m in chat_models()
        ]
