"""手动发送备份到邮箱；默认关闭，必须管理员主动触发。"""
import asyncio
import re

from core import backup, backup_email, config
from core.feature import ORDER_ADMIN, Setting, feature

_CMD = re.compile(r"^(?:发送邮箱备份|备份发邮箱|邮件备份)\s*$")

FEATURE = feature(
    "backup_email", title="邮箱备份", order=ORDER_ADMIN,
    help="发送邮箱备份（管理员，默认关闭）",
    patterns=[_CMD],
    settings=[
        Setting("ENABLED", "bool", False, "允许管理员发送邮箱备份", env="BACKUP_EMAIL_ENABLED"),
        Setting("SMTP_HOST", "text", "", "SMTP 地址", env="BACKUP_SMTP_HOST"),
        Setting("SMTP_PORT", "number", 587, "SMTP 端口", env="BACKUP_SMTP_PORT"),
        Setting("SMTP_USER", "text", "", "SMTP 用户名", env="BACKUP_SMTP_USER"),
        Setting("SMTP_PASSWORD", "password", "", "SMTP 密码", env="BACKUP_SMTP_PASSWORD"),
        Setting("TO", "text", "", "收件地址", env="BACKUP_EMAIL_TO"),
        Setting("TLS", "bool", True, "使用 STARTTLS", env="BACKUP_SMTP_TLS"),
    ],
    enabled=lambda: FEATURE.setting("ENABLED"),
)


@FEATURE.on_message
async def handle(ctx) -> None:
    if ctx.user_id not in config.BOT_ADMINS:
        await ctx.finish("这个动作只给管理员用。")
    # zip 压缩/读盘是同步操作，不能卡住 NoneBot 的事件循环；收藏文件较多
    # 时尤其明显，会让同一时间的 QQ 消息看起来像“机器人掉线”。
    raw, desc = await asyncio.to_thread(backup.make_zip)
    try:
        await backup_email.send_zip_async(
            raw, "qqbot_backup.zip", host=FEATURE.setting("SMTP_HOST"),
            port=int(FEATURE.setting("SMTP_PORT") or 587),
            user=FEATURE.setting("SMTP_USER"), password=FEATURE.setting("SMTP_PASSWORD"),
            target=FEATURE.setting("TO"), tls=bool(FEATURE.setting("TLS")))
    except Exception as e:  # noqa: BLE001
        await ctx.finish("邮箱备份发送失败：" + str(e)[:160])
    await ctx.finish("备份已发送到邮箱（" + desc + "）。")
