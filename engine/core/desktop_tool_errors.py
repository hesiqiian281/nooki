"""Shared pure exception identity; importing budgets must not load LLM configuration."""


class DesktopToolProtocolError(ValueError):
    """The model returned an unsupported or malformed desktop tool turn."""
