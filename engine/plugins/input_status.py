"""接收 NapCat/OneBot 的私聊输入状态通知。"""
from nonebot import on_notice
from nonebot.adapters.onebot.v11 import Event

from core import input_status

_notice = on_notice(block=False)


@_notice.handle()
async def _capture_input_status(event: Event):
    if (getattr(event, "notice_type", "") != "notify"
            or getattr(event, "sub_type", "") != "input_status"):
        return
    # NotifyEvent 对协议扩展字段保留 extra；群聊信号暂不参与回复时序。
    input_status.observe(
        user_id=getattr(event, "user_id", ""),
        group_id=getattr(event, "group_id", 0),
        status_text=getattr(event, "status_text", ""),
        event_time=getattr(event, "time", 0),
    )
