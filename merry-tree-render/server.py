#!/usr/bin/env python3
"""Merry Tree — a tiny Christmas-tree greeting-card web app.

A dependency-free Python server with JSON-file persistence.

Run:
    python server.py
    python server.py --port 8787 --data-dir ./data
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import traceback
from collections import deque
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_RE = re.compile(r"^[A-Z0-9]{4,8}$")
ROUTE_TREE_API_RE = re.compile(r"^/api/trees/([A-Za-z0-9]{4,8})/?$")
ROUTE_CARDS_API_RE = re.compile(r"^/api/trees/([A-Za-z0-9]{4,8})/cards/?$")
ROUTE_CARD_API_RE = re.compile(r"^/api/trees/([A-Za-z0-9]{4,8})/cards/([a-f0-9]{16})/?$")
ROUTE_TREE_PAGE_RE = re.compile(r"^/t/([A-Za-z0-9]{1,12})/?$")
ROUTE_ASSET_RE = re.compile(r"^/assets/([A-Za-z0-9._-]+)$")

THEMES = {"berry", "pine", "gold", "frost"}
VISIBILITIES = {"public", "private"}
MAX_CARDS_PER_TREE = 300
MAX_TREES = 20000
MAX_BODY_BYTES = 24_000

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
}


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime | None = None) -> str:
    return (dt or utc_now()).isoformat(timespec="seconds").replace("+00:00", "Z")


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def one_line(value, field: str, max_len: int, required: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(400, "invalid_field", f"{field}格式不正确")
    value = re.sub(r"[\r\n\t]+", " ", value)
    value = "".join(ch for ch in value if ord(ch) >= 32)
    value = re.sub(r"\s{2,}", " ", value).strip()
    if required and not value:
        raise ApiError(400, "empty_field", f"请填写{field}")
    if len(value) > max_len:
        raise ApiError(400, "too_long", f"{field}最多 {max_len} 个字")
    return value


def multi_line(value, field: str, max_len: int) -> str:
    if not isinstance(value, str):
        raise ApiError(400, "invalid_field", f"{field}格式不正确")
    value = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    value = "".join(ch for ch in value if ch == "\n" or ord(ch) >= 32)
    value = re.sub(r"\n{3,}", "\n\n", value).strip()
    if not value:
        raise ApiError(400, "empty_field", f"请写下{field}")
    if len(value) > max_len:
        raise ApiError(400, "too_long", f"{field}最多 {max_len} 个字")
    return value


def normalize_code(value: str) -> str:
    code = (value or "").strip().upper()
    if not CODE_RE.match(code):
        raise ApiError(404, "tree_not_found", "没有找到这棵圣诞树")
    return code


def card_view(card: dict) -> dict:
    return {
        "id": card["id"],
        "message": card["message"],
        "anonymous": card["anonymous"],
        "senderName": None if card["anonymous"] else card["senderName"],
        "visibility": card["visibility"],
        "theme": card["theme"],
        "createdAt": card["createdAt"],
    }


class Store:
    """Thread-safe JSON store. Data is intentionally simple and portable."""

    def __init__(self, data_dir: Path, seed_demo: bool = True):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.path = self.data_dir / "store.json"
        self.lock = threading.RLock()
        self.data = {"version": 1, "trees": {}}
        self._load()
        if seed_demo and not self.data["trees"]:
            self._seed_demo()

    # ---------- persistence ----------

    def _load(self) -> None:
        if not self.path.exists():
            self._save()
            return
        try:
            with self.path.open("r", encoding="utf-8") as fh:
                loaded = json.load(fh)
            if not isinstance(loaded, dict) or not isinstance(loaded.get("trees"), dict):
                raise ValueError("unexpected store shape")
            self.data = loaded
        except Exception as exc:  # Do not silently destroy a broken store.
            backup = self.path.with_name(f"store.broken-{int(time.time())}.json")
            try:
                self.path.replace(backup)
            except OSError:
                pass
            print(f"[warn] store.json 无法读取，已备份为 {backup.name}: {exc}", file=sys.stderr)
            self.data = {"version": 1, "trees": {}}
            self._save()

    def _save(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        with tmp.open("w", encoding="utf-8", newline="\n") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, self.path)

    # ---------- trees ----------

    def _new_code(self) -> str:
        for _ in range(200):
            code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(5))
            if code not in self.data["trees"]:
                return code
        raise ApiError(503, "code_exhausted", "树太多了，请稍后再试")

    def create_tree(self, owner_name: str, tree_name: str, greeting: str) -> tuple[dict, str]:
        with self.lock:
            if len(self.data["trees"]) >= MAX_TREES:
                raise ApiError(503, "full", "圣诞森林满员了，请稍后再来")
            code = self._new_code()
            owner_key = secrets.token_urlsafe(32)
            owner_name = one_line(owner_name, "你的称呼", 24)
            tree_name = one_line(
                tree_name, "树的名字", 32, required=False
            ) or f"{owner_name}的圣诞树"
            greeting = (
                multi_line(greeting, "写在树上的话", 140)
                if isinstance(greeting, str) and greeting.strip()
                else ""
            )
            tree = {
                "code": code,
                "name": tree_name,
                "ownerName": owner_name,
                "greeting": greeting,
                "ownerKeyHash": sha256(owner_key),
                "createdAt": iso(),
                "cards": [],
            }
            self.data["trees"][code] = tree
            self._save()
            return tree, owner_key

    def get_tree(self, code: str) -> dict:
        with self.lock:
            tree = self.data["trees"].get(code)
            if not tree:
                raise ApiError(404, "tree_not_found", "没有找到这棵圣诞树，检查一下树号吧")
            return tree

    def is_owner(self, tree: dict, owner_key: str | None) -> bool:
        if not owner_key:
            return False
        try:
            candidate = sha256(owner_key)
        except Exception:
            return False
        return hmac.compare_digest(candidate, tree["ownerKeyHash"])

    def add_card(
        self,
        code: str,
        message: str,
        anonymous: bool,
        sender_name: str,
        visibility: str,
        theme: str,
    ) -> dict:
        with self.lock:
            tree = self.get_tree(code)
            if len(tree["cards"]) >= MAX_CARDS_PER_TREE:
                raise ApiError(409, "tree_full", "这棵树的枝头挂满了，换一棵树试试吧")
            message = multi_line(message, "贺卡内容", 500)
            if visibility not in VISIBILITIES:
                raise ApiError(400, "invalid_visibility", "请选择公开或悄悄话")
            if theme not in THEMES:
                theme = "berry"
            if not anonymous:
                sender_name = one_line(sender_name, "你的名字", 24)
            else:
                sender_name = ""
            card = {
                "id": secrets.token_hex(8),
                "message": message,
                "anonymous": bool(anonymous),
                "senderName": sender_name if not anonymous else None,
                "visibility": visibility,
                "theme": theme,
                "createdAt": iso(),
            }
            tree["cards"].append(card)
            self._save()
            return card

    def delete_card(self, code: str, card_id: str) -> None:
        with self.lock:
            tree = self.get_tree(code)
            before = len(tree["cards"])
            tree["cards"] = [c for c in tree["cards"] if c["id"] != card_id]
            if len(tree["cards"]) == before:
                raise ApiError(404, "card_not_found", "这张贺卡已经不在树上了")
            self._save()

    def tree_payload(self, code: str, owner_key: str | None) -> dict:
        with self.lock:
            tree = self.get_tree(code)
            owner = self.is_owner(tree, owner_key)
            cards = tree["cards"] if owner else [
                c for c in tree["cards"] if c["visibility"] == "public"
            ]
            cards = sorted(cards, key=lambda c: c.get("createdAt", ""))
            payload = {
                "isOwner": owner,
                "tree": {
                    "code": tree["code"],
                    "name": tree["name"],
                    "ownerName": tree["ownerName"],
                    "greeting": tree["greeting"],
                    "createdAt": tree["createdAt"],
                },
                "cards": [card_view(c) for c in cards],
            }
            if owner:
                public_count = sum(1 for c in tree["cards"] if c["visibility"] == "public")
                payload["stats"] = {
                    "total": len(tree["cards"]),
                    "public": public_count,
                    "private": len(tree["cards"]) - public_count,
                }
            else:
                payload["stats"] = {"total": len(cards), "public": len(cards), "private": 0}
            return payload

    def stats(self) -> dict:
        with self.lock:
            trees = self.data["trees"].values()
            tree_count = len(self.data["trees"])
            card_count = sum(len(t["cards"]) for t in trees)
            public_count = sum(
                1 for t in trees for c in t["cards"] if c["visibility"] == "public"
            )
            return {"trees": tree_count, "cards": card_count, "publicCards": public_count}

    # ---------- demo ----------

    def _seed_demo(self) -> None:
        """A friendly sample tree so a fresh install is never an empty room."""
        now = utc_now()
        demo_cards = [
            (
                "小鹿",
                "第一场雪落下的时候，突然想起你说过的话。圣诞快乐，要一直一直开心呀。",
                "pine",
                "public",
                5,
                False,
            ),
            (
                None,
                "偷偷来挂一张卡片。谢谢你今年在我很难过的那天陪我走了很长一段路。",
                "gold",
                "public",
                3,
                True,
            ),
            (
                "阿星",
                "把今年的好运分你一半：剩下的那一半，我自己留着买热红酒。🍷",
                "berry",
                "public",
                2,
                False,
            ),
            (
                "Momo",
                "愿你的袜子里装满礼物，愿你的日子里装满惊喜。Merry Christmas!",
                "frost",
                "public",
                1,
                False,
            ),
        ]
        cards = []
        for sender, message, theme, visibility, hours_ago, anonymous in demo_cards:
            cards.append(
                {
                    "id": secrets.token_hex(8),
                    "message": message,
                    "anonymous": anonymous,
                    "senderName": None if anonymous else sender,
                    "visibility": visibility,
                    "theme": theme,
                    "createdAt": iso(now - timedelta(hours=hours_ago, minutes=17)),
                }
            )
        self.data["trees"]["MERRY"] = {
            "code": "MERRY",
            "name": "北极邮局的圣诞树",
            "ownerName": "圣诞老人",
            "greeting": "每张卡片都会变成一盏小灯。挑一个喜欢的位置，把想说的话挂上来吧。",
            "ownerKeyHash": sha256(secrets.token_urlsafe(32)),
            "createdAt": iso(now - timedelta(days=2)),
            "cards": cards,
        }
        self._save()


class RateLimiter:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.hits: dict[str, deque] = {}

    def hit(self, key: str, limit: int, window_seconds: int) -> None:
        now = time.monotonic()
        with self.lock:
            queue = self.hits.setdefault(key, deque())
            cutoff = now - window_seconds
            while queue and queue[0] < cutoff:
                queue.popleft()
            if len(queue) >= limit:
                raise ApiError(429, "rate_limited", "动作太快啦，休息一下再来")
            queue.append(now)
            if len(self.hits) > 5000:
                stale = [k for k, q in self.hits.items() if not q or q[-1] < cutoff]
                for k in stale[:1000]:
                    self.hits.pop(k, None)


class MerryServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address, handler, store: Store):
        super().__init__(address, handler)
        self.store = store
        self.rate = RateLimiter()


class Handler(BaseHTTPRequestHandler):
    server_version = "MerryTree"
    sys_version = ""

    # ---------- helpers ----------

    @property
    def store(self) -> Store:
        return self.server.store

    @property
    def rate(self) -> RateLimiter:
        return self.server.rate

    def client_ip(self) -> str:
        forwarded = self.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",", 1)[0].strip()[:64]
        return (self.client_address[0] if self.client_address else "unknown")[:64]

    def base_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; "
            "img-src 'self' data:; "
            "style-src 'self' 'unsafe-inline'; "
            "script-src 'self'; "
            "connect-src 'self'; "
            "font-src 'self' data:; "
            "base-uri 'none'; "
            "form-action 'self'; "
            "frame-ancestors 'none'",
        )

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.base_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
        cache: str = "no-cache",
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.base_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_error_json(self, status: int, code: str, message: str) -> None:
        self.send_json(status, {"error": {"code": code, "message": message}})

    def read_json(self) -> dict:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise ApiError(411, "length_required", "缺少请求内容")
        try:
            length = int(raw_length)
        except ValueError:
            raise ApiError(400, "bad_request", "请求格式不正确")
        if length <= 0:
            raise ApiError(400, "empty_body", "请求内容为空")
        if length > MAX_BODY_BYTES:
            raise ApiError(413, "body_too_large", "内容太长了")
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "invalid_json", "请求格式不正确")
        if not isinstance(payload, dict):
            raise ApiError(400, "invalid_json", "请求格式不正确")
        return payload

    def owner_key(self) -> str | None:
        key = self.headers.get("X-Owner-Key")
        if not key:
            return None
        key = key.strip()
        return key if 10 <= len(key) <= 200 else None

    def public_path(self, path: str) -> Path | None:
        """Resolve a public asset while preventing traversal."""
        name = unquote(path).lstrip("/")
        if not name or name.startswith(".") or ".." in Path(name).parts:
            return None
        candidate = (PUBLIC_DIR / name).resolve()
        try:
            candidate.relative_to(PUBLIC_DIR.resolve())
        except ValueError:
            return None
        return candidate if candidate.is_file() else None

    def serve_index(self) -> None:
        index = PUBLIC_DIR / "index.html"
        try:
            body = index.read_bytes()
        except OSError:
            self.send_error_json(503, "not_ready", "页面还没有准备好")
            return
        self.send_bytes(body, "text/html; charset=utf-8", cache="no-store")

    # ---------- lifecycle ----------

    def handle_one_request(self) -> None:
        try:
            super().handle_one_request()
        except (ConnectionResetError, BrokenPipeError):
            pass

    def log_message(self, fmt: str, *args) -> None:
        if os.environ.get("XMAS_QUIET") == "1":
            return
        print(f"[{self.log_date_time_string()}] {self.client_ip()} {fmt % args}", flush=True)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Allow", "GET, POST, DELETE, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.base_headers()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self.send_json(200, {"ok": True, "time": iso()})
            return

        if path == "/api/stats":
            self.send_json(200, self.store.stats())
            return

        match = ROUTE_TREE_API_RE.match(path)
        if match:
            try:
                payload = self.store.tree_payload(
                    normalize_code(match.group(1)), self.owner_key()
                )
                self.send_json(200, payload)
            except ApiError as exc:
                self.send_error_json(exc.status, exc.code, exc.message)
            return

        if path in ("/", "/index.html"):
            self.serve_index()
            return

        match = ROUTE_TREE_PAGE_RE.match(path)
        if match:
            self.serve_index()
            return

        if path == "/favicon.ico":
            favicon = PUBLIC_DIR / "favicon.svg"
            if favicon.is_file():
                self.send_bytes(favicon.read_bytes(), "image/svg+xml", cache="public, max-age=86400")
            else:
                self.send_error_json(404, "not_found", "页面不存在")
            return

        if path.startswith("/assets/"):
            match = ROUTE_ASSET_RE.match(path)
            if not match:
                self.send_error_json(404, "not_found", "资源不存在")
                return
            file_path = self.public_path(path)
            if not file_path:
                self.send_error_json(404, "not_found", "资源不存在")
                return
            content_type = MIME_TYPES.get(file_path.suffix.lower(), "application/octet-stream")
            self.send_bytes(file_path.read_bytes(), content_type, cache="no-cache")
            return

        self.send_error_json(404, "not_found", "页面不存在")

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            if path == "/api/trees":
                self.rate.hit(f"create:{self.client_ip()}", 8, 600)
                payload = self.read_json()
                owner_name = payload.get("ownerName")
                tree_name = payload.get("treeName", "")
                greeting = payload.get("greeting", "")
                tree, owner_key = self.store.create_tree(owner_name, tree_name, greeting)
                self.send_json(
                    201,
                    {
                        "tree": {
                            "code": tree["code"],
                            "name": tree["name"],
                            "ownerName": tree["ownerName"],
                            "greeting": tree["greeting"],
                            "createdAt": tree["createdAt"],
                        },
                        "ownerKey": owner_key,
                    },
                )
                return

            match = ROUTE_CARDS_API_RE.match(path)
            if match:
                code = normalize_code(match.group(1))
                self.rate.hit(f"card:{self.client_ip()}", 24, 600)
                payload = self.read_json()
                anonymous = payload.get("anonymous", False)
                if not isinstance(anonymous, bool):
                    raise ApiError(400, "invalid_field", "匿名选项格式不正确")
                visibility = payload.get("visibility", "public")
                if visibility not in VISIBILITIES:
                    raise ApiError(400, "invalid_visibility", "请选择公开或悄悄话")
                theme = payload.get("theme", "berry")
                if theme not in THEMES:
                    theme = "berry"
                card = self.store.add_card(
                    code,
                    payload.get("message", ""),
                    anonymous,
                    payload.get("senderName", ""),
                    visibility,
                    theme,
                )
                self.send_json(201, {"card": card_view(card)})
                return

            self.send_error_json(404, "not_found", "接口不存在")
        except ApiError as exc:
            self.send_error_json(exc.status, exc.code, exc.message)
        except Exception:
            traceback.print_exc()
            self.send_error_json(500, "server_error", "服务器开小差了，请稍后再试")

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        match = ROUTE_CARD_API_RE.match(path)
        if not match:
            self.send_error_json(404, "not_found", "接口不存在")
            return
        try:
            code = normalize_code(match.group(1))
            tree = self.store.get_tree(code)
            if not self.store.is_owner(tree, self.owner_key()):
                raise ApiError(403, "forbidden", "只有树的主人可以取下这张贺卡")
            self.store.delete_card(code, match.group(2))
            self.send_json(200, {"ok": True})
        except ApiError as exc:
            self.send_error_json(exc.status, exc.code, exc.message)
        except Exception:
            traceback.print_exc()
            self.send_error_json(500, "server_error", "服务器开小差了，请稍后再试")


def lan_ip() -> str | None:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.4)
        try:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
        finally:
            sock.close()
    except OSError:
        return None


def main() -> None:
    # Windows consoles often default to GBK; make the banner and logs predictable.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass

    parser = argparse.ArgumentParser(description="Merry Tree greeting-card server")
    parser.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8787")))
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("XMAS_DATA_DIR", str(BASE_DIR / "data")),
    )
    parser.add_argument("--no-demo", action="store_true", default=os.environ.get("SEED_DEMO") == "0")
    args = parser.parse_args()

    store = Store(Path(args.data_dir), seed_demo=not args.no_demo)
    server = MerryServer((args.host, args.port), Handler, store)
    port = server.server_address[1]

    print("", flush=True)
    print("  ✦  Merry Tree  ·  圣诞树邮局", flush=True)
    print(f"  本机打开:  http://127.0.0.1:{port}", flush=True)
    if args.host in ("0.0.0.0", "::"):
        ip = lan_ip()
        if ip and not ip.startswith("127."):
            print(f"  同一网络:  http://{ip}:{port}", flush=True)
    print(f"  数据文件:  {store.path}", flush=True)
    print("  按 Ctrl+C 停止", flush=True)
    print("", flush=True)

    try:
        server.serve_forever(poll_interval=0.4)
    except KeyboardInterrupt:
        print("\n  圣诞树熄灯了，晚安。", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
