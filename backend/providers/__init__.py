"""Inference providers report measured completion tokens with their response."""

import os
import time
from dataclasses import dataclass
from typing import Protocol

import httpx
from pydantic import BaseModel, ConfigDict, Field


class ModelSettings(BaseModel):
    model_config = ConfigDict(frozen=True)

    provider: str
    model: str
    temperature: float = Field(default=0.2, ge=0, le=2)
    seed: int = 417
    max_tokens: int = Field(default=1024, gt=0)

    @classmethod
    def from_env(cls):
        provider = os.getenv("DARWIN_PROVIDER", "ollama")
        model = os.getenv("DARWIN_MODEL", "qwen2.5-coder:1.5b" if provider == "ollama" else "")
        if provider not in {"ollama", "openai"} or not model:
            raise ValueError("Set DARWIN_PROVIDER to ollama or openai and configure DARWIN_MODEL.")
        return cls(provider=provider, model=model, temperature=float(os.getenv("DARWIN_TEMPERATURE", "0.2")),
                   seed=int(os.getenv("DARWIN_MODEL_SEED", "417")),
                   max_tokens=int(os.getenv("DARWIN_MAX_COMPLETION_TOKENS", "1024")))


@dataclass(frozen=True)
class Generation:
    output: str
    tokens: int | None
    latency_ms: int


class Provider(Protocol):
    def generate(self, system: str, prompt: str, settings: ModelSettings, *, schema=None) -> Generation: ...
    def close(self) -> None: ...


class InferenceError(RuntimeError):
    pass


class ChatProvider:
    def __init__(self, provider):
        self.ollama = provider == "ollama"
        if self.ollama:
            base = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")
            headers = {}
        else:
            base = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1")
            key = os.getenv("OPENAI_API_KEY")
            headers = {"Authorization": f"Bearer {key}"} if key else {}
        self.client = httpx.Client(base_url=base.rstrip("/") + "/", headers=headers, timeout=120)

    def generate(self, system, prompt, settings, *, schema=None):
        payload = {"model": settings.model, "stream": False,
                   "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}]}
        if self.ollama:
            path = "api/chat"
            payload["options"] = {"temperature": settings.temperature, "seed": settings.seed,
                                  "num_predict": settings.max_tokens, "num_ctx": 4096}
            if schema:
                payload["format"] = schema
        else:
            path = "chat/completions"
            payload.update(temperature=settings.temperature, seed=settings.seed, max_tokens=settings.max_tokens)
            if schema:
                payload["response_format"] = {"type": "json_object"}
        start = time.monotonic()
        try:
            response = self.client.post(path, json=payload)
            response.raise_for_status()
            result = response.json()
            if self.ollama:
                output, tokens = result["message"]["content"], result.get("eval_count")
            else:
                output = result["choices"][0]["message"]["content"]
                tokens = (result.get("usage") or {}).get("completion_tokens")
        except httpx.HTTPStatusError as error:
            raise InferenceError(f"Inference returned HTTP {error.response.status_code}.") from error
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as error:
            raise InferenceError(f"Inference failed ({type(error).__name__}).") from error
        if not isinstance(output, str):
            raise InferenceError("Inference response did not contain text.")
        tokens = tokens if type(tokens) is int and tokens >= 0 else None
        return Generation(output, tokens, round((time.monotonic() - start) * 1000))

    def close(self):
        self.client.close()
