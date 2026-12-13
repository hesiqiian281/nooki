"""可测试的免打扰时间判断。"""


def parse_hm(value: str, default: int) -> int:
    """把 HH:MM 转为当天分钟；配置错误时回退到 default。"""
    try:
        parts = str(value or "").strip().split(":")
        if len(parts) != 2:
            return default
        hour, minute = int(parts[0]), int(parts[1])
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            return default
        return hour * 60 + minute
    except (TypeError, ValueError):
        return default


def in_window(now_minute: int, start: str = "23:00", end: str = "07:00") -> bool:
    """判断当前分钟是否在免打扰窗口内，支持跨午夜区间。"""
    now = max(0, min(1439, int(now_minute)))
    begin = parse_hm(start, 23 * 60)
    finish = parse_hm(end, 7 * 60)
    if begin == finish:
        return True
    if begin < finish:
        return begin <= now < finish
    return now >= begin or now < finish


def is_quiet_now(start: str = "23:00", end: str = "07:00", now=None) -> bool:
    """用本地时间判断当前是否免打扰，now 可传 datetime 便于测试。"""
    if now is None:
        from datetime import datetime

        now = datetime.now()
    return in_window(now.hour * 60 + now.minute, start, end)
