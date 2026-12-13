"""兼容 shim：统一入口在 core.llm_service，传输实现仍在 core.llm。

为什么还留这个文件：
- 全项目 12 个调用方写的是 ``deepseek.chat_text`` 这样的模块属性调用，
  tools/test_culture.py / test_draw.py 的打桩也是替换 ``xxx.deepseek.chat_text``
  —— 模块属性打桩要求这些名字真实挂在本模块上，删文件会全断；
- 新代码请直接 ``from core import llm``。

用法没变：chat_text / chat_vision / chat_with_history / list_models + DeepSeekError
（现在等价于 llm.LLMError），当前用哪家厂商由 .env 的 LLM_PROVIDER 决定。
"""
from .llm_service import (  # noqa: F401
    DeepSeekError,
    LLMError,
    chat_text,
    chat_vision,
    chat_with_history,
    chat_with_history_stream,
    close_shared_clients,
    list_models,
)
