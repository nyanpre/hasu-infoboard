#!/usr/bin/env python3
"""hasu_events.json から公開用 data/events.json と calendar.ics を生成する。

元データ (既定): <repoの親>/x-discord-watcher/hasu_events.json
出力    (既定): <repo>/data/events.json と <repo>/calendar.ics

公開JSONには表示に必要な項目だけをホワイトリストで含める
(series / account などの内部項目は含めない)。

calendar.ics は Googleカレンダー等への購読用フィード。
開催/発売/放送日、申込開始、申込締切（〆付き）を別イベントとして含める。
時刻が分かるものは Asia/Tokyo の時刻付き、分からないものは終日。
内容が変わっていない場合は DTSTAMP も含めて書き換えない
（毎朝の実行で無駄な差分・commit を作らないため）。

使い方:
  python3 tools/export_data.py           # 生成のみ
  python3 tools/export_data.py --push    # 生成 + 変更があれば commit して push
  python3 tools/export_data.py --source PATH --output PATH --ics-output PATH
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = REPO_ROOT.parent / "x-discord-watcher" / "hasu_events.json"
DEFAULT_OUTPUT = REPO_ROOT / "data" / "events.json"
DEFAULT_ICS_OUTPUT = REPO_ROOT / "calendar.ics"

SITE_URL = "https://nyanpre.github.io/hasu-infoboard/"
CAL_NAME = "蓮ノ空まとめ"
DTSTAMP_PLACEHOLDER = "DTSTAMP:__DTSTAMP__"

EVENT_FIELDS = [
    "name", "category", "event_date", "event_end", "time", "venue",
    "apply_start", "apply_deadline", "status", "url", "body",
]
PHASE_FIELDS = ["label", "kind", "apply_start", "apply_deadline"]


def convert(events):
    if not isinstance(events, list):
        raise ValueError("元データは配列である必要があります")
    out = []
    for e in events:
        if not isinstance(e, dict) or not e.get("name"):
            continue
        item = {k: e.get(k) for k in EVENT_FIELDS}
        phases = []
        for p in e.get("phases") or []:
            if isinstance(p, dict):
                phases.append({k: p.get(k) for k in PHASE_FIELDS})
        if phases:
            item["phases"] = phases
        out.append(item)
    out.sort(key=lambda x: (x.get("event_date") or "9999-12-31", x["name"]))
    return out


# ---------------- calendar.ics 生成 ----------------

def parse_date(value):
    if not value:
        return None
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(value))
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def parse_start_time(text):
    """time 文字列から開始時刻を取る。開演表記があれば開演を優先。"""
    if not text:
        return None, False
    m = re.search(r"(\d{1,2}):(\d{2})\s*開演", str(text))
    is_curtain = m is not None
    if not m:
        m = re.search(r"(\d{1,2}):(\d{2})", str(text))
    if not m:
        return None, False
    hour, minute = int(m.group(1)), int(m.group(2))
    if hour > 23 or minute > 59:
        return None, False
    return time(hour, minute), is_curtain


def ics_escape(text):
    return (
        str(text)
        .replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
        .replace("\r", "\\n")
    )


def fold_line(line):
    """RFC 5545: 1行75オクテット以内に折り返す（UTF-8の途中で切らない）。"""
    if len(line.encode("utf-8")) <= 75:
        return line
    # エスケープ列（\n など）の途中で折り返さないよう、\ と次の1文字を1単位にする
    units = []
    i = 0
    while i < len(line):
        if line[i] == "\\" and i + 1 < len(line):
            units.append(line[i:i + 2])
            i += 2
        else:
            units.append(line[i])
            i += 1
    parts = []
    current = ""
    current_bytes = 0
    limit = 75
    for ch in units:
        ch_bytes = len(ch.encode("utf-8"))
        if current_bytes + ch_bytes > limit:
            parts.append(current)
            current = " " + ch
            current_bytes = 1 + ch_bytes
            limit = 75
        else:
            current += ch
            current_bytes += ch_bytes
    parts.append(current)
    return "\r\n".join(parts)


def make_uid(item, kind, label, day):
    seed = "|".join([
        item.get("name") or "",
        item.get("event_date") or "",
        kind,
        label or "",
        day.isoformat() if day else "",
    ])
    digest = hashlib.sha1(seed.encode("utf-8")).hexdigest()[:24]
    return f"{digest}@hasu-infoboard.nyanpre.github.io"


def description_lines(item, extra=None):
    lines = []
    if extra:
        lines.extend(extra)
    if item.get("category"):
        lines.append(f"カテゴリ: {item['category']}")
    if item.get("venue"):
        lines.append(f"会場: {item['venue']}")
    if item.get("time"):
        lines.append(f"時間: {item['time']}")
    if item.get("body"):
        lines.append(str(item["body"]))
    if item.get("url"):
        lines.append(f"元リンク: {item['url']}")
    lines.append(f"蓮ノ空まとめ: {SITE_URL}")
    return lines


def build_vevent(item, kind, label, day, summary, extra_desc=None):
    """kind: event / apply_start / apply_deadline。day は開始日 (date)。"""
    lines = ["BEGIN:VEVENT", f"UID:{make_uid(item, kind, label, day)}", DTSTAMP_PLACEHOLDER]
    start_time = None
    is_curtain = False
    if kind == "event":
        start_time, is_curtain = parse_start_time(item.get("time"))
    if start_time is not None:
        start_dt = datetime.combine(day, start_time)
        # 終了時刻はデータに無いため、開演は2時間・それ以外は1時間の枠にする
        end_dt = start_dt + timedelta(hours=2 if is_curtain else 1)
        lines.append(f"DTSTART;TZID=Asia/Tokyo:{start_dt:%Y%m%dT%H%M%S}")
        lines.append(f"DTEND;TZID=Asia/Tokyo:{end_dt:%Y%m%dT%H%M%S}")
    else:
        end_day = day + timedelta(days=1)
        if kind == "event":
            event_end = parse_date(item.get("event_end"))
            if event_end and event_end > day:
                end_day = event_end + timedelta(days=1)
        lines.append(f"DTSTART;VALUE=DATE:{day:%Y%m%d}")
        lines.append(f"DTEND;VALUE=DATE:{end_day:%Y%m%d}")
    lines.append(f"SUMMARY:{ics_escape(summary)}")
    if item.get("venue"):
        lines.append(f"LOCATION:{ics_escape(item['venue'])}")
    desc = "\n".join(description_lines(item, extra_desc))
    lines.append(f"DESCRIPTION:{ics_escape(desc)}")
    if item.get("category"):
        lines.append(f"CATEGORIES:{ics_escape(item['category'])}")
    if item.get("url"):
        lines.append(f"URL:{item['url']}")
    lines.append("END:VEVENT")
    sort_key = (day.isoformat(), start_time.isoformat() if start_time else "", summary)
    return sort_key, lines


def build_calendar(events):
    """(DTSTAMPプレースホルダ入りのICS文字列, 種別ごとの件数) を返す。"""
    vevents = []
    counts = {"event": 0, "apply_start": 0, "apply_deadline": 0}
    for item in events:
        name = item["name"]
        category = item.get("category") or ""
        is_reservation = "予約" in category
        start_word = "予約開始" if is_reservation else "申込開始"
        deadline_word = "予約締切" if is_reservation else "申込締切"

        event_day = parse_date(item.get("event_date"))
        if event_day:
            vevents.append(build_vevent(item, "event", "", event_day, name))
            counts["event"] += 1

        phases = item.get("phases") or []
        phase_starts = [(p.get("label") or "", parse_date(p.get("apply_start")), p)
                        for p in phases if parse_date(p.get("apply_start"))]
        phase_deadlines = [(p.get("label") or "", parse_date(p.get("apply_deadline")), p)
                           for p in phases if parse_date(p.get("apply_deadline"))]

        # フェーズがある場合はフェーズを正とし、項目レベルの日付は重複させない
        starts = phase_starts or (
            [("", parse_date(item.get("apply_start")), None)]
            if parse_date(item.get("apply_start")) else []
        )
        deadlines = phase_deadlines or (
            [("", parse_date(item.get("apply_deadline")), None)]
            if parse_date(item.get("apply_deadline")) else []
        )

        for label, day, phase in starts:
            summary = f"{start_word}（{label}）{name}" if label else f"{start_word} {name}"
            extra = []
            if phase and phase.get("apply_deadline"):
                extra.append(f"{deadline_word}: {phase['apply_deadline']}")
            vevents.append(build_vevent(item, "apply_start", label, day, summary, extra))
            counts["apply_start"] += 1
        for label, day, phase in deadlines:
            summary = f"〆{deadline_word}（{label}）{name}" if label else f"〆{deadline_word} {name}"
            extra = [f"{deadline_word}日です。締切時刻は公式発表でご確認ください。"]
            if phase and phase.get("apply_start"):
                extra.append(f"{start_word}: {phase['apply_start']}")
            vevents.append(build_vevent(item, "apply_deadline", label, day, summary, extra))
            counts["apply_deadline"] += 1

    vevents.sort(key=lambda x: x[0])

    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//hasu-infoboard//Hasunosora Info Board//JA",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        f"X-WR-CALNAME:{ics_escape(CAL_NAME)}",
        "X-WR-TIMEZONE:Asia/Tokyo",
        "REFRESH-INTERVAL;VALUE=DURATION:P1D",
        "X-PUBLISHED-TTL:P1D",
        "BEGIN:VTIMEZONE",
        "TZID:Asia/Tokyo",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        "TZOFFSETFROM:+0900",
        "TZOFFSETTO:+0900",
        "TZNAME:JST",
        "END:STANDARD",
        "END:VTIMEZONE",
    ]
    for _, vevent_lines in vevents:
        lines.extend(vevent_lines)
    lines.append("END:VCALENDAR")
    text = "\r\n".join(fold_line(line) for line in lines) + "\r\n"
    return text, counts


def normalize_ics(text):
    return re.sub(r"DTSTAMP:[^\r\n]*", DTSTAMP_PLACEHOLDER, text)


def write_calendar(events, output):
    """内容が変わった時だけ DTSTAMP を更新して書き込む。(件数, 更新したか)"""
    text, counts = build_calendar(events)
    if output.exists():
        existing = output.read_bytes().decode("utf-8")  # CRLFを保持して比較する
        if normalize_ics(existing) == text:
            return counts, False
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(text.replace(DTSTAMP_PLACEHOLDER, f"DTSTAMP:{stamp}").encode("utf-8"))
    return counts, True


# ---------------- git ----------------

def git(*args, check=True):
    return subprocess.run(
        ["git", "-C", str(REPO_ROOT), *args],
        check=check, capture_output=True, text=True,
    )


def commit_and_push(outputs):
    rels = []
    for output in outputs:
        try:
            rels.append(str(output.resolve().relative_to(REPO_ROOT)))
        except ValueError:
            print(f"--push はリポジトリ内の出力のみ対応です: {output}", file=sys.stderr)
            return 1
    staged = git("diff", "--cached", "--name-only").stdout.split()
    others = [p for p in staged if p not in rels]
    if others:
        print(f"他のファイルがステージ済みのため push を中止します: {others}", file=sys.stderr)
        return 1
    git("add", "--", *rels)
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        print("生成物に変更なし。commit/push はしません。")
        return 0
    git("commit", "-m", "蓮ノ空データ更新 (data/events.json, calendar.ics)", "--", *rels)
    git("push", "origin", "HEAD")
    print("commit して push しました。GitHub Pages へ自動デプロイされます。")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    ap.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    ap.add_argument("--ics-output", type=Path, default=DEFAULT_ICS_OUTPUT)
    ap.add_argument("--push", action="store_true",
                    help="生成後、変更があれば生成物だけ commit して push する")
    args = ap.parse_args()

    if not args.source.exists():
        print(f"元データが見つかりません: {args.source}", file=sys.stderr)
        return 1
    events = convert(json.loads(args.source.read_text(encoding="utf-8")))
    if not events:
        print("変換結果が0件のため書き込みません。", file=sys.stderr)
        return 1
    args.output.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(events, ensure_ascii=False, indent=2) + "\n"
    changed = not args.output.exists() or args.output.read_text(encoding="utf-8") != text
    if changed:
        args.output.write_text(text, encoding="utf-8")
    print(f"{args.output}: {len(events)}件 ({'更新' if changed else '変更なし'})")

    counts, ics_changed = write_calendar(events, args.ics_output)
    total = sum(counts.values())
    print(
        f"{args.ics_output}: {total}件 "
        f"(開催/発売/放送 {counts['event']} / 申込開始 {counts['apply_start']} / "
        f"申込締切 {counts['apply_deadline']}) ({'更新' if ics_changed else '変更なし'})"
    )

    if args.push:
        return commit_and_push([args.output, args.ics_output])
    return 0


if __name__ == "__main__":
    sys.exit(main())
