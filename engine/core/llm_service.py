"""统一的大模型服务入口。

业务模块通过这个边界调用文本、视觉和带历史对话，厂商选择、超时、重试
和错误归一化仍由 core.llm 负责。保留显式函数而不是到处传底层模块，方便
后续加入限流、指标和按任务选择模型。
"""
from .llm import (  # noqa: F401
    DeepSeekError,
    LLMError,
    chat_text,
    chat_vision,
    chat_with_history,
    chat_with_history_stream,
    close_shared_clients,
    list_models,
)
