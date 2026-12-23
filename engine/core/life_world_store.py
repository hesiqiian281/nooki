"""SQLite 事件存储、长连接复用、内存投影缓存、安全心跳压缩与 SSE 广播中心。

设计约束：
- 严守三表不可变契约：`events`（Append-Only）、`state_snapshot`（增量投影）、`consumer_cursors`（独立游标）。
- 同一 DB 路径只打开一次 SQLite 长连接并只跑一次建表 DDL；若运行期/单测热切换 `DB_PATH` 则自动关闭旧连接并重新初始化。
- 内存投影缓存配合 `MAX(id)` 新鲜度核验，零新增事件时跳过 JSON 反序列化与无效 `commit()`。
- `compact_redundant_ticks()` 仅清理已被快照及全部消费游标越过的连续中间空 `tick` 行，绝不触碰任何叙事事件。
"""
from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
import sqlite3
import threading
import time
from typing import Any, Callable

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    actor_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    artifact_ref TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_events_actor_id ON events(actor_id, id);

CREATE TABLE IF NOT EXISTS state_snapshot (
    actor_id TEXT PRIMARY KEY,
    last_event_id INTEGER NOT NULL DEFAULT 0,
    state_json TEXT NOT NULL,
    updated_ts REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS consumer_cursors (
    consumer_name TEXT PRIMARY KEY,
    last_event_id INTEGER NOT NULL DEFAULT 0,
    updated_ts REAL NOT NULL
);
"""

LOC_DISPLAY_NAMES: dict[str, str] = {
    "home:desk": "公寓她的书桌前",
    "home:player_desk": "公寓跨屏传讯角（留给你的小书桌旁）",
    "home:sofa": "公寓壁炉沙发旁",
    "home:bed": "公寓独立卧室床边",
    "home:window": "公寓阳光玻璃花房窗边",
    "home:balcony": "公寓玄关门边",
    "home:shelf": "公寓书房藏品展柜旁",
    "town:cafe": "溪畔慢街红顶咖啡奶茶店",
    "teashop:counter": "Qwen 大小姐奶茶店吧台",
    "teashop:booths": "Qwen 大小姐奶茶店卡座",
    "town:bookstore": "溪畔独立书店",
    "library:reading_desk": "Claude 溪畔图书馆阅读桌",
    "library:shelf_chronicle": "Claude 溪畔图书馆编年史架",
    "town:shop": "溪畔慢街杂货礼品铺",
    "town:park": "溪畔慢街曲溪篝火公园",
    "town:bottle_cove": "溪畔慢街南湖漂流瓶沙滩",
    "town:post_office": "溪畔慢街时空邮局",
    "town:vinyl_kiosk": "溪畔慢街黑胶唱片亭",
    "vinyl:dj_booth": "Grok 黑胶电台屋 · DJ 直播台",
    "vinyl:dj_console": "Grok 黑胶电台屋 · DJ 控制台",
    "vinyl:stage": "Grok 黑胶电台屋 · 迷你摇滚舞台",
    "vinyl:rack": "Grok 黑胶电台屋 · 黑胶唱片墙",
    "vinyl:lounge": "Grok 黑胶电台屋 · 真空管试听角",
    "vinyl:window": "Grok 黑胶电台屋 · 观景木窗",
    "town:bulletin": "溪畔慢街水鸟广场布告栏",
    "town:ferry_dock": "溪畔慢街南湾扩展渡口",
    "town:neighbor_1": "溪畔慢街东街青苔小屋",
    "town:neighbor_2": "溪畔慢街东街暖蜜小屋",
    "west:lighthouse": "河西灯塔半岛星见灯塔",
    "west:stargaze_deck": "河西灯塔半岛观星木露台",
    "west:picnic": "河西灯塔半岛林间野餐坪",
    "plot:fishing_pier": "河西灯塔半岛海角钓鱼栈桥",
    "plot:farm_east": "山谷自由领地草莓菜园",
    "plot:mine_cave": "山谷自由领地北崖水晶矿洞",
    "plot:ranch_south": "山谷自由领地云朵牧场",
    "sandbox:free": "东郊山谷自由领地",
}


class LifeWorldService:
    """管理 SQLite Event Journal、连接复用、增量投影快照、消费游标及 SSE 订阅推送。"""

    def __init__(
        self,
        *,
        db_path_getter: Callable[[], Path],
        reduce_fn: Callable[..., dict[str, Any]],
        default_state_fn: Callable[[str], dict[str, Any]],
        priority_mode_fn: Callable[[dict[str, Any], float], str],
        norm_actor_fn: Callable[[Any], str],
    ) -> None:
        self._db_path_getter = db_path_getter
        self._reduce_fn = reduce_fn
        self._default_state_fn = default_state_fn
        self._priority_mode_fn = priority_mode_fn
        self._norm_actor_fn = norm_actor_fn

        self._lock = threading.RLock()
        self._subs: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]] = {}
        self._conn: sqlite3.Connection | None = None
        self._conn_path: Path | None = None
        self._snap_cache: dict[str, tuple[int, dict[str, Any]]] = {}
        self._connect_count: int = 0
        self._schema_init_count: int = 0

    def _close_conn_locked(self) -> None:
        conn = self._conn
        self._conn = None
        self._conn_path = None
        self._snap_cache.clear()
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    def close_connections(self) -> None:
        """优雅关闭复用连接并清空内存缓存（停机或测试切换 DB 路径时释放 Windows 文件句柄）。"""
        with self._lock:
            self._close_conn_locked()

    def shrink_memory(self) -> bool:
        """在不破坏连接复用的前提下释放 SQLite 闲置页缓存。"""
        with self._lock:
            if self._conn is None:
                return False
            try:
                self._conn.execute("PRAGMA shrink_memory")
                return True
            except Exception:
                return False

    def _get_conn_locked(self) -> sqlite3.Connection:
        db_file = Path(self._db_path_getter())
        resolved = db_file.resolve()
        if self._conn is not None:
            if self._conn_path == resolved and resolved.exists():
                return self._conn
            self._close_conn_locked()

        db_file.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(db_file), timeout=10.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA wal_autocheckpoint=200")
        conn.execute("PRAGMA busy_timeout=10000")
        conn.executescript(_SCHEMA_SQL)
        conn.commit()
        self._conn = conn
        self._conn_path = resolved
        self._connect_count += 1
        self._schema_init_count += 1
        return conn

    def _row_to_event(self, row: sqlite3.Row) -> dict[str, Any]:
        try:
            payload = json.loads(row["payload_json"])
        except Exception:
            payload = {}
        return {
            "id": int(row["id"]),
            "ts": float(row["ts"]),
            "actor_id": str(row["actor_id"]),
            "event_type": str(row["event_type"]),
            "payload": payload if isinstance(payload, dict) else {},
            "artifact_ref": str(row["artifact_ref"] or ""),
        }

    def _attach_runtime_fields(self, base_state: dict[str, Any], last_event_id: int, now_ts: float) -> dict[str, Any]:
        from . import life_world, life_world_theater

        projected = copy.deepcopy(base_state)
        projected["last_event_id"] = last_event_id
        projected["priority_mode"] = self._priority_mode_fn(projected, now_ts)
        cur_th = projected.get("active_theater")
        if isinstance(cur_th, dict) and cur_th.get("active") and float(now_ts) >= float(cur_th.get("expires_ts") or 0.0):
            projected["active_theater"] = {**cur_th, "active": False}
        projected["neighbors"] = life_world_theater.compute_neighbors_roster(projected, now_ts)
        projected["town_status"] = life_world.compute_town_status(projected, now_ts)
        projected["world_brain"] = life_world.get_world_brain_status(
            str(projected.get("actor_id") or ""), now_ts=now_ts, state=projected
        )
        projected["brain_cues"] = life_world.get_recent_brain_cues(str(projected.get("actor_id") or ""), limit=3)
        return projected

    def _project_locked(
        self,
        conn: sqlite3.Connection,
        actor_id: str,
        now_ts: float,
    ) -> tuple[dict[str, Any], int, bool]:
        aid = self._norm_actor_fn(actor_id)
        max_row = conn.execute("SELECT MAX(id) AS mid FROM events WHERE actor_id = ?", (aid,)).fetchone()
        latest_ev_id = int(max_row["mid"] or 0) if max_row is not None else 0

        cached = self._snap_cache.get(aid)
        if cached is not None and cached[0] == latest_ev_id:
            return self._attach_runtime_fields(cached[1], latest_ev_id, now_ts), latest_ev_id, False

        snap_row = conn.execute(
            "SELECT last_event_id, state_json FROM state_snapshot WHERE actor_id = ?",
            (aid,),
        ).fetchone()
        if snap_row is not None:
            last_id = int(snap_row["last_event_id"])
            try:
                base_state = json.loads(snap_row["state_json"])
            except Exception:
                base_state = self._default_state_fn(aid)
                last_id = 0
        else:
            base_state = self._default_state_fn(aid)
            last_id = 0

        delta_rows = conn.execute(
            "SELECT id, ts, actor_id, event_type, payload_json, artifact_ref "
            "FROM events WHERE actor_id = ? AND id > ? ORDER BY id ASC",
            (aid, last_id),
        ).fetchall()

        wrote_snapshot = False
        if delta_rows:
            deltas = [self._row_to_event(r) for r in delta_rows]
            projected_base = self._reduce_fn(base_state, deltas, actor_id=aid)
            new_last_id = deltas[-1]["id"]
            conn.execute(
                """
                INSERT INTO state_snapshot(actor_id, last_event_id, state_json, updated_ts)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(actor_id) DO UPDATE SET
                    last_event_id = excluded.last_event_id,
                    state_json = excluded.state_json,
                    updated_ts = excluded.updated_ts
                """,
                (aid, new_last_id, json.dumps(projected_base, ensure_ascii=False), float(now_ts)),
            )
            wrote_snapshot = True
        else:
            projected_base = base_state
            new_last_id = last_id

        self._snap_cache[aid] = (new_last_id, copy.deepcopy(projected_base))
        return self._attach_runtime_fields(projected_base, new_last_id, now_ts), new_last_id, wrote_snapshot

    def append_event(
        self,
        actor_id: str,
        event_type: str,
        payload: dict[str, Any] | None = None,
        *,
        artifact_ref: str = "",
        ts: float | None = None,
        broadcast: bool = True,
    ) -> dict[str, Any]:
        aid = self._norm_actor_fn(actor_id)
        now = time.time() if ts is None else float(ts)
        clean_payload = payload if isinstance(payload, dict) else {}
        clean_ref = str(artifact_ref or "")[:500]
        with self._lock:
            conn = self._get_conn_locked()
            cur = conn.execute(
                "INSERT INTO events(ts, actor_id, event_type, payload_json, artifact_ref) VALUES (?, ?, ?, ?, ?)",
                (now, aid, str(event_type)[:48], json.dumps(clean_payload, ensure_ascii=False), clean_ref),
            )
            ev_id = int(cur.lastrowid or 0)
            state, _, _ = self._project_locked(conn, aid, now)
            conn.commit()
        if broadcast:
            self._notify_subscribers(aid, state)
        return {"id": ev_id, "ts": now, "actor_id": aid, "event_type": str(event_type), "state": state}

    def get_state(self, actor_id: str = "", *, now_ts: float | None = None) -> dict[str, Any]:
        aid = self._norm_actor_fn(actor_id)
        now = time.time() if now_ts is None else float(now_ts)
        with self._lock:
            conn = self._get_conn_locked()
            state, _, wrote_snapshot = self._project_locked(conn, aid, now)
            if wrote_snapshot:
                conn.commit()
        return state

    def list_events(self, actor_id: str = "", *, after_id: int = 0, limit: int = 200) -> list[dict[str, Any]]:
        aid = self._norm_actor_fn(actor_id)
        with self._lock:
            conn = self._get_conn_locked()
            rows = conn.execute(
                "SELECT id, ts, actor_id, event_type, payload_json, artifact_ref "
                "FROM events WHERE actor_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                (aid, max(0, int(after_id)), max(1, min(1000, int(limit)))),
            ).fetchall()
            return [self._row_to_event(r) for r in rows]

    def get_cursor(self, consumer_name: str) -> int:
        with self._lock:
            conn = self._get_conn_locked()
            row = conn.execute(
                "SELECT last_event_id FROM consumer_cursors WHERE consumer_name = ?",
                (str(consumer_name),),
            ).fetchone()
            return int(row["last_event_id"]) if row is not None else 0

    def advance_cursor(self, consumer_name: str, last_event_id: int, *, ts: float | None = None) -> None:
        now = time.time() if ts is None else float(ts)
        eid = max(0, int(last_event_id))
        with self._lock:
            conn = self._get_conn_locked()
            conn.execute(
                """
                INSERT INTO consumer_cursors(consumer_name, last_event_id, updated_ts)
                VALUES (?, ?, ?)
                ON CONFLICT(consumer_name) DO UPDATE SET
                    last_event_id = MAX(consumer_cursors.last_event_id, excluded.last_event_id),
                    updated_ts = excluded.updated_ts
                """,
                (str(consumer_name), eid, now),
            )
            conn.commit()

    def compact_redundant_ticks(self, actor_id: str = "", *, keep_recent: int = 20) -> dict[str, Any]:
        """安全压缩历史连续冗余空 tick 行：
        - 仅清理已被 state_snapshot 及该角色所有 consumer_cursors 越过的连续中间 tick；
        - 绝不删除任何非 tick 事件，也不删除最近 keep_recent 条事件或每段连续 tick 的首尾端点。
        """
        aid = self._norm_actor_fn(actor_id)
        keep_n = max(0, int(keep_recent))
        with self._lock:
            conn = self._get_conn_locked()
            snap_row = conn.execute(
                "SELECT last_event_id FROM state_snapshot WHERE actor_id = ?",
                (aid,),
            ).fetchone()
            snap_id = int(snap_row["last_event_id"]) if snap_row is not None else 0
            if snap_id <= 0:
                return {"ok": True, "deleted": 0, "safe_watermark": 0}

            cur_rows = conn.execute(
                "SELECT last_event_id FROM consumer_cursors WHERE consumer_name LIKE ?",
                (f"%:{aid}",),
            ).fetchall()
            safe_id = snap_id
            for r in cur_rows:
                cid = int(r["last_event_id"] or 0)
                if cid < safe_id:
                    safe_id = cid
            if safe_id <= 0:
                return {"ok": True, "deleted": 0, "safe_watermark": 0}

            if keep_n > 0:
                tail_rows = conn.execute(
                    "SELECT id FROM events WHERE actor_id = ? ORDER BY id DESC LIMIT ?",
                    (aid, keep_n),
                ).fetchall()
                if len(tail_rows) >= keep_n:
                    oldest_kept = int(tail_rows[-1]["id"])
                    safe_id = min(safe_id, oldest_kept - 1)
                else:
                    return {"ok": True, "deleted": 0, "safe_watermark": 0}

            if safe_id <= 0:
                return {"ok": True, "deleted": 0, "safe_watermark": 0}

            rows = conn.execute(
                "SELECT id, event_type FROM events WHERE actor_id = ? AND id <= ? ORDER BY id ASC",
                (aid, safe_id),
            ).fetchall()
            del_ids: list[int] = []
            total = len(rows)
            for idx in range(1, total - 1):
                if (
                    rows[idx - 1]["event_type"] == "tick"
                    and rows[idx]["event_type"] == "tick"
                    and rows[idx + 1]["event_type"] == "tick"
                ):
                    del_ids.append(int(rows[idx]["id"]))

            if del_ids:
                for offset in range(0, len(del_ids), 400):
                    chunk = del_ids[offset : offset + 400]
                    placeholders = ",".join("?" for _ in chunk)
                    conn.execute(f"DELETE FROM events WHERE id IN ({placeholders})", chunk)
                conn.commit()
            return {"ok": True, "deleted": len(del_ids), "safe_watermark": safe_id}

    def get_storage_stats(self, actor_id: str = "") -> dict[str, Any]:
        aid = self._norm_actor_fn(actor_id)
        with self._lock:
            conn = self._get_conn_locked()
            row = conn.execute(
                "SELECT COUNT(*) AS total, SUM(CASE WHEN event_type = 'tick' THEN 1 ELSE 0 END) AS ticks "
                "FROM events WHERE actor_id = ?",
                (aid,),
            ).fetchone()
            snap_row = conn.execute(
                "SELECT last_event_id FROM state_snapshot WHERE actor_id = ?",
                (aid,),
            ).fetchone()
            total = int(row["total"] or 0) if row is not None else 0
            ticks = int(row["ticks"] or 0) if row is not None else 0
            return {
                "actor_id": aid,
                "event_count": total,
                "tick_count": ticks,
                "non_tick_count": max(0, total - ticks),
                "snapshot_last_event_id": int(snap_row["last_event_id"]) if snap_row is not None else 0,
                "connect_count": self._connect_count,
                "schema_init_count": self._schema_init_count,
                "cache_entries": len(self._snap_cache),
            }

    def build_brain_l1_context(self, persona_id: str = "", *, now_ts: float | None = None) -> str:
        """L1 低频稳定记忆层：按天蒸馏的经历摘要 + 进行中的跨天事务，日常不频繁变化。"""
        aid = self._norm_actor_fn(persona_id)
        now = time.time() if now_ts is None else float(now_ts)
        state = self.get_state(aid, now_ts=now)
        lines: list[str] = []

        mems = state.get("daily_memories") or []
        if mems:
            lines.append("【近期生活日结（L1 稳定记忆）】")
            for m in mems[-2:]:
                lines.append(f"- {m.get('day', '')}：{m.get('summary', '')}")

        active_arcs = [
            a for a in (state.get("ongoing_arcs") or {}).values()
            if isinstance(a, dict) and a.get("status") == "active"
        ]
        if active_arcs:
            lines.append("【跨天进行中的小事】")
            for a in sorted(active_arcs, key=lambda x: float(x.get("updated_ts") or 0.0), reverse=True)[:3]:
                ch = f"（{a['chapter']}）" if a.get("chapter") else ""
                lines.append(f"- 《{a.get('title', '')}》{ch} 进度 {a.get('progress_pct', 0)}%")

        return "\n".join(lines)

    def build_brain_l2_context(self, persona_id: str = "", *, now_ts: float | None = None) -> tuple[str, int]:
        aid = self._norm_actor_fn(persona_id)
        now = time.time() if now_ts is None else float(now_ts)
        state = self.get_state(aid, now_ts=now)
        cursor_name = f"brain_chat:{aid}"
        cursor = self.get_cursor(cursor_name)
        unread_events = self.list_events(aid, after_id=cursor, limit=40)

        factual_rows: list[tuple[int, str, str]] = []
        player_rows: list[str] = []
        theater_interjects: list[dict[str, Any]] = []
        theater_summaries: list[str] = []
        max_seen_id = cursor
        for ev in unread_events:
            max_seen_id = max(max_seen_id, ev["id"])
            etype = ev["event_type"]
            payload = ev["payload"]
            by_player = str(payload.get("performed_by") or "") == "player"
            if etype == "life_action_done" and payload.get("summary"):
                if by_player:
                    player_rows.append(str(payload["summary"]))
                else:
                    factual_rows.append((ev["id"], str(payload["summary"]), ev["artifact_ref"]))
            elif etype in ("bottle_thrown", "bottle_opened", "polaroid_snapped") and by_player:
                if etype == "bottle_opened" and payload.get("author"):
                    player_rows.append(f"在南湖沙滩捡起了「{payload['author']}」的漂流瓶")
                elif etype == "bottle_thrown":
                    player_rows.append("在南湖沙滩投出了一只漂流瓶")
                elif etype == "polaroid_snapped" and payload.get("caption"):
                    player_rows.append(f"拍了一张像素拍立得「{payload['caption']}」")
            elif etype == "theater_started" and payload.get("log_summary"):
                theater_summaries.append(str(payload["log_summary"]))
            elif etype == "theater_interjected":
                theater_interjects.append(payload)
            elif etype == "work_finished" and payload.get("title"):
                factual_rows.append((ev["id"], f"刚配合完成任务「{str(payload['title'])[:40]}」", ev["artifact_ref"]))

        loc_desc = LOC_DISPLAY_NAMES.get(state.get("location", ""), state.get("location", "公寓"))
        fatigue = float((state.get("drives") or {}).get("fatigue") or 0.0)
        weather = state.get("weather") or {}
        ts_info = state.get("town_status") if isinstance(state.get("town_status"), dict) else {}
        phase_str = str(ts_info.get("day_phase") or "")
        city_prefix = f"{weather['city']} " if weather.get("city") else ""
        w_kind = str(weather.get("kind") or weather.get("condition") or "").lower()
        w_int = str(weather.get("intensity") or "").lower()
        is_snow = bool(weather.get("is_snow")) or w_kind == "snow"
        is_rain = bool(weather.get("is_rain")) or w_kind in ("rain", "storm")
        outdoor_cue = ""
        if is_snow:
            outdoor_cue = "（户外已积厚雪）" if w_int == "heavy" else ("（户外覆盖薄雪）" if w_int == "moderate" else "（窗外飘雪）")
        elif is_rain:
            outdoor_cue = "（户外大雨积水）" if w_int == "heavy" else "（路面湿润有水洼）"
        phase_part = f" · {phase_str}" if phase_str else ""
        weather_desc = (
            f"{city_prefix}{weather.get('label', '晴朗')}"
            + (f" {weather['temp_c']}℃" if weather.get("temp_c") is not None else "")
            + phase_part
            + outdoor_cue
        )

        extra_bits: list[str] = []
        custom_cnt = int(ts_info.get("custom_structure_count") or 0)
        if custom_cnt > 0:
            extra_bits.append(f"山谷自由领地已修建 {custom_cnt} 座建筑")
        desk_items = state.get("player_desk_items") or []
        if desk_items:
            extra_bits.append("小屋跨屏传讯角正摆着：" + "、".join(str(i.get("label") or "") for i in desk_items[-3:]))
        fs = state.get("focus_session") or {}
        if fs.get("active"):
            extra_bits.append(f"正在灵感温室陪伴专注「{fs.get('title', '专注')}」（培育{fs.get('plant_name', '花苗')}中）")
        extra_str = ("；" + "；".join(extra_bits)) if extra_bits else ""

        lines = [
            f"【栖隅生态瓶实时近况（仅是你所在像素世界这一侧的只读事实，切勿当作用户现实房间）】当前位置：{loc_desc}；状态：{state.get('activity_state', 'idle')}；疲惫度：{int(round(fatigue * 100))}%；窗外同步天气：{weather_desc}{extra_str}。"
        ]
        if factual_rows:
            lines.append("【未向对方提过的真实经历增量（可自然带出，勿编造未记录的事）】")
            for _, text, ref in factual_rows[-4:]:
                ref_part = f"（来源：{ref}）" if ref else ""
                lines.append(f"- {text}{ref_part}")
        else:
            lines.append("（最近没有新的未提过外出或事件记录；如被问刚才在干嘛，请按当前位置与真实状态如实回答，禁止编造。）")
        if player_rows:
            lines.append("【主人刚刚在小镇的动态（旁观事实，并非你亲自做的，聊天时可自然提起或夸夸）】")
            for ptxt in player_rows[-3:]:
                lines.append(f"- 主人刚刚：{ptxt}")
        if theater_interjects:
            from . import life_world_theater

            latest_ij = theater_interjects[-1]
            played = latest_ij.get("played_beats") if isinstance(latest_ij.get("played_beats"), list) else []
            lines.append("【主人刚刚在街角茶话会点击「插话接梗」（请自然顺着刚演过的台词接住主人的话，勿重复念剧本）】")
            for b in played[-5:]:
                if isinstance(b, dict) and b.get("text"):
                    actor_name = life_world_theater.ACTOR_DISPLAY_NAMES.get(str(b.get("actor") or ""), str(b.get("actor") or "邻居"))
                    lines.append(f"- {actor_name}：{str(b['text'])[:88]}")
        elif theater_summaries:
            lines.append("【刚刚小镇发生的一场街角茶话会（可自然聊起）】")
            for ts_line in theater_summaries[-2:]:
                lines.append(f"- {ts_line}")

        return "\n".join(lines), max_seen_id

    def mark_brain_consumed(self, persona_id: str, event_id: int, *, ts: float | None = None) -> None:
        if int(event_id or 0) <= 0:
            return
        aid = self._norm_actor_fn(persona_id)
        self.advance_cursor(f"brain_chat:{aid}", int(event_id), ts=ts)

    def subscribe(self, actor_id: str = "") -> asyncio.Queue[dict[str, Any]]:
        aid = self._norm_actor_fn(actor_id)
        loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=32)
        with self._lock:
            self._subs.setdefault(aid, set()).add((loop, q))
        return q

    def unsubscribe(self, actor_id: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
        aid = self._norm_actor_fn(actor_id)
        with self._lock:
            bucket = self._subs.get(aid)
            if not bucket:
                return
            for pair in list(bucket):
                if pair[1] is queue:
                    bucket.discard(pair)
            if not bucket:
                self._subs.pop(aid, None)

    def shutdown_subscribers(self) -> None:
        with self._lock:
            self._subs.clear()
            self._close_conn_locked()

    def _notify_subscribers(self, actor_id: str, state: dict[str, Any]) -> None:
        aid = self._norm_actor_fn(actor_id)
        with self._lock:
            targets = list(self._subs.get(aid) or ())
        for loop, q in targets:
            if loop.is_closed():
                continue

            def _push(target_q: asyncio.Queue[dict[str, Any]] = q, payload: dict[str, Any] = state) -> None:
                if target_q.full():
                    try:
                        target_q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                try:
                    target_q.put_nowait(payload)
                except asyncio.QueueFull:
                    pass

            try:
                loop.call_soon_threadsafe(_push)
            except RuntimeError:
                pass
