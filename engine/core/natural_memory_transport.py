"""Host-only opt-in DTOs for the natural-memory text candidate; never permissions."""
from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class NaturalMemoryPolicy:
    provider: str
    model: str = field(repr=False)
    base_url: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class CompletionDiagnostic:
    finish_reason: str
    content_state: str
    has_reasoning: bool


def valid_policy(value):
    return (type(value) is NaturalMemoryPolicy and type(value.provider) is str
            and value.provider == "deepseek"
            and type(value.model) is str and 0 < len(value.model) <= 256
            and type(value.base_url) is str and 0 < len(value.base_url) <= 2048)


def valid_completion(value):
    return (type(value) is CompletionDiagnostic
            and type(value.finish_reason) is str and value.finish_reason in {"length", "stop", "filter", "unknown"}
            and type(value.content_state) is str and value.content_state in {"empty", "whitespace", "nonempty", "type"}
            and type(value.has_reasoning) is bool)


def completion_diagnostic(choice, message):
    reason = choice.get("finish_reason") if type(choice) is dict else None
    finish = reason if type(reason) is str and reason in {"length", "stop"} else "filter" if reason == "content_filter" else "unknown"
    content = message.get("content") if type(message) is dict else None
    state = "type" if type(content) is not str else "empty" if not content else "whitespace" if not content.strip() else "nonempty"
    if type(message) is dict and (message.get("tool_calls") or message.get("function_call")):
        state = "type"
    # Presence only. Never inspect, retain or forward reasoning text.
    return CompletionDiagnostic(finish, state, type(message) is dict and "reasoning_content" in message)
