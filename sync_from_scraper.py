import argparse
from getpass import getpass
import json
import time
import os
import re
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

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

SCRAPER_DIR = Path(os.environ.get("SCRAPER_DIR") or
                   Path.home() / "OneDrive" / "Desktop" / "IlearnU_Web_Scraper")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # Never forward the private key to another endpoint.


def endpoint(origin):
    url = urlsplit(origin)
    local = url.scheme == "http" and url.hostname in ("127.0.0.1", "localhost")
    if (not url.hostname or url.username is not None or url.path not in ("", "/")
            or url.query or url.fragment or (url.scheme != "https" and not local)):
        raise ValueError("Use the HTTPS app origin shown in Profile.")
    return origin.rstrip("/") + "/api/ilearn/ingest"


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


def snapshot(path):
    raw = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(raw, list) or not raw or not all(
        isinstance(row, dict) and all(isinstance(row.get(field), str) and row[field].strip()
        for field in ("id", "type", "task_name", "subject")) for row in raw
    ):
        raise ValueError("No complete class posts in latest_tasks.json yet.")
    return json.dumps({"tasks":normalize_tasks(raw)}, ensure_ascii=False).encode("utf-8")


def upload(url, key, data):
    request = Request(url, data=data, headers={
        "Content-Type":"application/json", "X-Ingest-Token":key,
    })
    with build_opener(NoRedirect()).open(request, timeout=15) as response:
        result = json.load(response)
    if not isinstance(result, dict) or not result.get("tasks_ingested") or not result.get("code"):
        raise ValueError("Unexpected server reply.")
    return result


def main():
    parser = argparse.ArgumentParser(description="Connect one iLearnU cache to your 2BYTE block.")
    parser.add_argument("--watch", action="store_true", help="Retry and check for changes every minute")
    parser.add_argument("--dir", type=Path, default=SCRAPER_DIR, help="Folder containing latest_tasks.json")
    args = parser.parse_args()
    origin = os.getenv("ILEARN_APP_ORIGIN") or input("App origin shown in Profile: ").strip()
    try:
        url = endpoint(origin)
    except ValueError:
        print("Use the HTTPS app origin shown in Profile, or localhost for testing.")
        return 1
    key = os.getenv("ILEARN_UPLOAD_KEY") or getpass("Private scraper key (hidden): ").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", key):
        print("Use the private scraper key from Profile, not the classmate code.")
        return 1
    previous = None
    while True:
        try:
            data = snapshot(args.dir / "latest_tasks.json")
            if data != previous:
                result = upload(url,key,data)
                previous = data
                code = result["code"]
                print(f"Block code {code[:5]}-{code[5:]} · {result['tasks_ingested']} posts synced.", flush=True)
            if not args.watch:
                return 0
        except HTTPError as exc:
            print(f"Upload refused (HTTP {exc.code}). Check the app address and scraper key.", flush=True)
            if not args.watch or exc.code in (401,403,404):
                return 1
        except (OSError, ValueError, TypeError, URLError):
            print("Waiting for a readable latest_tasks.json and a working connection.", flush=True)
            if not args.watch:
                return 1
        time.sleep(60)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
