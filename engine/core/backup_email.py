"""通过 SMTP 发送本地备份；未配置时绝不尝试联网。"""
from __future__ import annotations

import asyncio
import smtplib
from email.message import EmailMessage


def send_zip(raw: bytes, name: str, *, host: str, port: int, user: str,
             password: str, target: str, tls: bool = True) -> None:
    if not host or not target:
        raise ValueError("未配置 SMTP 地址或收件地址")
    msg = EmailMessage()
    msg["Subject"] = "QQ 机器人备份 " + str(name)
    msg["From"] = user or target
    msg["To"] = target
    msg.set_content("这是 qq-deepseek-bot 控制台手动发出的本地备份。")
    msg.add_attachment(raw, maintype="application", subtype="zip", filename=name)
    with smtplib.SMTP(host, int(port or 587), timeout=20) as smtp:
        if tls:
            smtp.starttls()
        if user:
            smtp.login(user, password)
        smtp.send_message(msg)


async def send_zip_async(*args, **kwargs) -> None:
    await asyncio.to_thread(send_zip, *args, **kwargs)
