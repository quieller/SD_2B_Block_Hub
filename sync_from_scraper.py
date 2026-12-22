import json
import os
import re
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

def load_env_file(path: Path):
    """Load KEY=VALUE pairs from .env without overriding existing environment variables."""
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key:
            os.environ.setdefault(key, val)


load_env_file(Path(__file__).parent / ".env")

# Point this to your existing IlearnU_Web_Scraper folder (or override via .env / SCRAPER_DIR)
SCRAPER_DIR = Path(os.environ.get("SCRAPER_DIR") or r"C:\Users\Ezecquiel\OneDrive\Desktop\TEMPORARY\site_viewer")
APP_INGEST_URL = os.environ.get("APP_INGEST_URL", "http://127.0.0.1:5000/api/ingest").strip()
INGEST_TOKEN = os.environ.get("INGEST_TOKEN", "").strip()


def load_json(path: Path):
    if not path.exists():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def parse_external_id(ext_id: str):
    parts = [p.strip() for p in str(ext_id or "").split("|")]
    if len(parts) < 4:
        return {}
    return {
        "kind": parts[0].lower() if parts[0] else "",
        "source_url": parts[1] if parts[1].startswith(("http://", "https://")) else "",
        "course_code": parts[2],
        "title": parts[3],
        "posted_at": parts[4] if len(parts) >= 5 else "",
    }


def task_body(task, source_url):
    body = str(task.get("description") or task.get("body") or task.get("details") or "").strip()
    links = task.get("links")
    if not isinstance(links, list):
        return body
    seen = {source_url}
    extras = []
    for link in links:
        if not isinstance(link, str):
            continue
        link = link.strip()
        if link in seen or re.search(r'[\s<>"\x00-\x1f]', link):
            continue
        if link in body:
            continue
        try:
            url = urlsplit(link)
            if url.scheme not in ("http", "https") or not url.hostname:
                continue
        except ValueError:
            continue
        extras.append(link)
        seen.add(link)
    return "\n".join([body, *extras]).strip()


def normalize_tasks(raw):
    items = raw if isinstance(raw, list) else raw.get("tasks", [])
    out = []
    for i, t in enumerate(items):
        if not isinstance(t, dict):
            continue
        ext_id = str(t.get("external_id") or t.get("id") or t.get("url") or f"task-{i}")
        parsed = parse_external_id(ext_id)
        title = (
            t.get("task_name")
            or t.get("title")
            or t.get("name")
            or t.get("activity")
            or t.get("label")
            or parsed.get("title")
            or "Untitled Task"
        )
        raw_due = str(t.get("deadline") or t.get("due_at") or t.get("due_date") or t.get("due") or "").strip()
        due_at = "" if raw_due.lower() in ("none", "null", "n/a") else raw_due
        kind = (t.get("kind") or t.get("type") or t.get("category") or parsed.get("kind") or "task").lower()
        source_url = str(t.get("source_url") or t.get("url") or t.get("link") or parsed.get("source_url") or "").strip()
        out.append(
            {
                "external_id": ext_id,
                "kind": kind,
                "title": str(title).strip(),
                "course_code": str(
                    t.get("course_code") or t.get("course") or t.get("subject") or parsed.get("course_code") or ""
                ).strip(),
                "due_at": due_at,
                "posted_at": str(
                    t.get("date_uploaded")
                    or t.get("posted_at")
                    or t.get("posted")
                    or t.get("date")
                    or parsed.get("posted_at")
                    or ""
                ).strip(),
                "source_url": source_url,
                "body": task_body(t, source_url),
            }
        )
    return out


def split_time_range(raw_time: str):
    if not raw_time:
        return "", ""
    parts = re.split(r"\s*[–—-]\s*", raw_time.strip(), maxsplit=1)
    if len(parts) == 2:
        return parts[0].strip(), parts[1].strip()
    return raw_time.strip(), ""


def normalize_schedule(raw):
    items = raw if isinstance(raw, list) else raw.get("schedule", [])
    out = []
    for s in items:
        if not isinstance(s, dict):
            continue
        start_time = str(s.get("start_time") or s.get("start") or "").strip()
        end_time = str(s.get("end_time") or s.get("end") or "").strip()
        if not start_time and not end_time:
            start_time, end_time = split_time_range(str(s.get("time") or s.get("time_range") or ""))
        out.append(
            {
                "course_code": str(s.get("course_code") or s.get("code") or s.get("subject") or "").strip(),
                "course_name": str(s.get("course_name") or s.get("name") or s.get("title") or "").strip(),
                "day_of_week": str(s.get("day") or s.get("day_of_week") or "").strip(),
                "start_time": start_time,
                "end_time": end_time,
                "room": str(s.get("room") or "").strip(),
                "professor_name": str(s.get("professor") or s.get("professor_name") or "").strip(),
            }
        )
    return out


def main():
    if not SCRAPER_DIR.exists():
        print(f"Scraper directory not found: {SCRAPER_DIR}")
        print("Set SCRAPER_DIR environment variable to point to your IlearnU_Web_Scraper folder.")
        return 1

    tasks_path = SCRAPER_DIR / "latest_tasks.json"
    tasks = normalize_tasks(load_json(tasks_path))

    if not tasks:
        print(f"No tasks found in {SCRAPER_DIR} (checked {tasks_path.name}).")
        return 0

    data = json.dumps({"tasks": tasks}).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if INGEST_TOKEN:
        headers["X-Ingest-Token"] = INGEST_TOKEN
    req = Request(APP_INGEST_URL, data=data, headers=headers, method="POST")
    try:
        with urlopen(req, timeout=15) as resp:
            print("Synced to block app:", resp.read().decode("utf-8"))
    except HTTPError as exc:
        print(f"Ingest failed (HTTP {exc.code}): {exc.read().decode('utf-8', errors='replace')}")
        return 1
    except URLError as exc:
        print(f"Could not reach block app at {APP_INGEST_URL}: {exc.reason}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
