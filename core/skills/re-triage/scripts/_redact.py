"""Shared secret redaction for triage.py and extract_endpoints.py (one source, so the two never drift).

Both scripts load this file by path (importlib, from their own folder) because `python -I` removes the
script folder from sys.path. Masks show only the kind of a value (e.g. AKIA***), never its length or any of its characters.
"""
from __future__ import annotations

import re

# A query or fragment parameter whose name contains one of these words has its value masked
# (api_token, x-api-key, sessionToken, oauth_signature, passwd ...); the name length is capped against backtracking.
SECRET_PARAM_WORDS = ("token", "key", "secret", "pass", "pwd", "sig", "auth", "credential", "session", "jwt",
                      "assertion", "code")
URL_USERINFO_RE = re.compile(r"(://[^/\s:@?#]*:)[^/\s?#]+(?=@)")
URL_TOKEN_USER_RE = re.compile(r"(://)[^/\s:@?#]{16,}(?=@)")   # a token used as the username; git@ stays
SECRET_PARAM_RE = re.compile(r"([?&;#][\w.\-\[\]]{0,40}?(?:%s)[\w.\-\[\]]{0,40}=)[^&#\s\"']*"
                             % "|".join(SECRET_PARAM_WORDS), re.I)
# "password=hunter2", "api_key: abc": the word and its separator stay, the value goes.
KEYWORD_VALUE_RE = re.compile(r"""((?<![A-Za-z0-9])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\w{0,20}"""
                              r"""["'>]?\s{0,3}[=:]\s{0,3}["']?)[^\s"'&;,<]+""", re.I)
# One-line PEM (escaped backslash-n, as in a service-account JSON): everything after the BEGIN header goes, up to the END.
PEM_INLINE_RE = re.compile(r"(-----BEGIN [A-Z ]*PRIVATE KEY-----)(?:(?!-----END ).)*(-----END [A-Z ]*PRIVATE KEY-----)?")
BEARER_RE = re.compile(r"(\bBearer\s+)[A-Za-z0-9._~+/=\-]{12,}", re.I)

# Token shapes, each with the label its mask shows. The JWT branch may not start inside a longer [\w-] run:
# with only \b, every "-eyJ" in one long run was a fresh start that rescanned the whole run.
SECRET_SHAPES = [
    ("AKIA", r"AKIA[0-9A-Z]{16}"),
    ("AIza", r"AIza[0-9A-Za-z_\-]{35}"),
    ("sk_live", r"sk_live_[0-9A-Za-z]{10,}"),
    ("sk-", r"(?<![\w-])sk-[0-9A-Za-z_\-]{20,}"),
    ("gh_token", r"gh[pousr]_[0-9A-Za-z]{30,}"),
    ("github_pat", r"github_pat_[0-9A-Za-z_]{20,}"),
    ("xox", r"xox[baprs]-[0-9A-Za-z-]{10,}"),
    ("jwt", r"(?<![\w-])eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
]
SECRET_SHAPE_RE = re.compile(r"\b(%s)" % "|".join(pattern for _, pattern in SECRET_SHAPES))   # group 1 = the whole token
SECRET_SHAPE_LABELS = [(label, re.compile(pattern)) for label, pattern in SECRET_SHAPES]
PEM_BEGIN_RE = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
PEM_END_RE = re.compile(r"-----END [A-Z ]*PRIVATE KEY-----")
REDACTED = "***"


def mask_shape(match: re.Match) -> str:
    """Kind of a token-shaped value, e.g. 'AKIA***'; no character of the value itself. No spaces or
    brackets, so a URL that holds the token stays one URL."""
    value = match.group(1)
    label = next(label for label, pattern in SECRET_SHAPE_LABELS if pattern.fullmatch(value))
    return label + REDACTED


def redact(text: str) -> str:
    """Hide secrets inside any printed value (URLs included): the userinfo password or token-shaped
    username, the value of a secret-named query parameter or fragment field, 'keyword=value' pairs,
    Bearer tokens and every token shape. Host and path stay readable."""
    text = PEM_INLINE_RE.sub(lambda m: m.group(1) + REDACTED + (m.group(2) or ""), text)
    text = URL_USERINFO_RE.sub(lambda m: m.group(1) + REDACTED, text)
    text = URL_TOKEN_USER_RE.sub(lambda m: m.group(1) + REDACTED, text)
    text = SECRET_PARAM_RE.sub(lambda m: m.group(1) + REDACTED, text)
    text = KEYWORD_VALUE_RE.sub(lambda m: m.group(1) + REDACTED, text)
    text = BEARER_RE.sub(lambda m: m.group(1) + REDACTED, text)
    return SECRET_SHAPE_RE.sub(mask_shape, text)


def drop_private_key_bodies(lines: list[str]) -> list[str]:
    """Keep the BEGIN line, drop every line up to and including the matching END line of a private key."""
    kept, inside = [], False
    for line in lines:
        if inside:
            inside = PEM_END_RE.search(line) is None
            continue
        kept.append(line)
        if PEM_BEGIN_RE.search(line) and not PEM_END_RE.search(line):
            inside = True
    return kept
