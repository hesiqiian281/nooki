"""Finite informational choices only; never an input/commit permission."""
import re

_FORBIDDEN = re.compile(
    r"payment|pay|purchase|buy|transfer|billing|account|security|password|passcode|credential|token|secret|private|privacy|install|uninstall|shutdown|restart|elevat|administrator|command|terminal|powershell|cmd\.exe|"
    # "登录/sign-in" are deliberately NOT forbidden: the QR-login recipe must ask the user
    # to scan and log in, and naming an action is not requesting a secret. Everything that
    # actually IS a secret (codes, keys, seeds) stays rejected.
    r"支付|付款|购买|转账|账单|账户|账号|安全|密码|口令|凭据|令牌|密钥|秘密|私密|隐私|安装|卸载|关机|重启|提权|管理员|命令|终端|验证码|动态码|认证码|助记词|"
    r"API.?key|(?<![A-Za-z])OTP(?![A-Za-z])|verification.?code|seed.?phrase", re.I)


def valid_informational_text(text, limit=80):
    return (isinstance(text, str) and bool(text.strip())
            and len(text.encode("utf-16-le", errors="surrogatepass")) // 2 <= limit
            and not re.search(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]", text)
            and not _FORBIDDEN.search(text))


def valid_clarification(value):
    return (isinstance(value, dict) and set(value) == {"question", "choices"}
            and valid_informational_text(value["question"], 300) and isinstance(value["choices"], list)
            and 2 <= len(value["choices"]) <= 4 and all(valid_informational_text(text) for text in value["choices"])
            and len({text.strip() for text in value["choices"]}) == len(value["choices"]))
