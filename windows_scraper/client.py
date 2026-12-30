"""One local scraper. The website hosts the database and manages all blocks."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

HERE = Path(__file__).resolve().parent


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def send(origin, payload, key=None):
    if not re.fullmatch(r"(?:https://[A-Za-z0-9.-]+|http://(?:localhost|127\.0\.0\.1))(?::\d+)?", origin):
        raise ValueError("Invalid server address")
    path = "/api/ilearn/ingest" if key else "/api/ilearn/pair"
    headers = {"Content-Type": "application/json"}
    if key:
        headers["X-Ingest-Token"] = key
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = Request(origin+path, data=data, headers=headers, method="POST")
    with build_opener(NoRedirect()).open(req, timeout=20) as response:
        return json.load(response)


def connect(origin):
    # Windows protects the device key for this user. Never save iLearnU credentials.
    import win32crypt
    name = hashlib.sha256(f"{origin}|{HERE}".encode()).hexdigest()
    path = Path(os.environ["LOCALAPPDATA"]) / "2BYTE" / "Scrapers" / (name+".bin")
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        key = win32crypt.CryptUnprotectData(path.read_bytes(), None, None, None, 1)[1].decode()
        try:
            return key, send(origin, {"check":True}, key)
        except HTTPError as error:
            if error.code != 401:
                raise
            print("Previous pairing revoked. Ask your administrator for a new setup code.")
    from getpass import getpass
    code = getpass("Private setup code from your administrator (hidden): ").strip()
    reply = send(origin, {"setup":code})
    key = reply.pop("upload_key")
    path.write_bytes(win32crypt.CryptProtectData(key.encode(), "2BYTE", None, None, None, 1))
    claim = reply.pop("operator_code", None)
    if claim:
        print("Private block admin code (one use, expires in 24 hours)")
        print("-".join(claim[i:i+4] for i in range(0,16,4)))
        print("Enter it in 2BYTE registration or Profile > My block to become block admin.")
        print("Keep it private. Share only the 10-character classmate code after sync.")
    return key, reply


def choose(options):
    rows = list(options.items())
    for i, (_, label) in enumerate(rows,1):
        print(f"  {i}. {label}")
    print("Share only classes authorized for your block. Posts and links go to its members.")
    while True:
        value = input("Class numbers separated by commas, or ALL: ").strip()
        try:
            indices = set(range(1,len(rows)+1)) if value.upper()=="ALL" else {int(s) for s in value.split(",")}
            if indices and min(indices)>=1 and max(indices)<=len(rows):
                return dict(rows[n-1] for n in sorted(indices))
        except ValueError:
            pass
        print("Choose from the listed numbers.")


async def monitor(origin, key, browser):
    import reader
    from playwright.async_api import Error
    context = await browser.new_context()
    page = await context.new_page()
    selected = None
    previous = None
    while browser.is_connected() and not page.is_closed():
        try:
            state = await asyncio.to_thread(send, origin, {"check": True}, key)
            if state["paused"]:
                print("Administrator paused this feed. Checking again in 15 minutes.")
            else:
                if not selected:
                    selected = choose(await reader.classes(page))
                items = await reader.scrape(page, selected)
                payload = {"unchanged":True} if previous == items else {"tasks":items,"courses":list(selected.values())}
                await asyncio.to_thread(send, origin, payload, key)
                previous = items
                code = state["code"]
                print(f"Synced {len(selected)} classes and {len(items)} posts. Classmate code {code[:5]}-{code[5:]}. Next check in 15 minutes.")
        except HTTPError as error:
            if error.code == 401:
                print("This scraper has been disconnected by the administrator.")
                return
            print(f"Hub responded with HTTP {error.code}. Will retry in 15 minutes.")
        except (ValueError, Error):
            if page.is_closed():
                return
            print("Incomplete scan. Check sign-in in the iLearnU window. No changes published.")
        except OSError:
            print("Connection failed. Will retry in 15 minutes.")
        try:
            await asyncio.wait_for(page.wait_for_event("close", timeout=0), timeout=900)
        except asyncio.TimeoutError:
            continue
        except Error:
            return
        return


async def main():
    from playwright.async_api import async_playwright
    origin = json.loads((HERE/"server.json").read_text(encoding="utf-8"))["origin"]
    print("2BYTE server:", origin)
    key, block = await asyncio.to_thread(connect, origin)
    print("Paired with", block["name"], "· Closing the browser or pressing Ctrl+C stops the scraper.")
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="msedge", headless=False)
        try:
            await monitor(origin, key, browser)
        finally:
            await browser.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except (KeyboardInterrupt, EOFError):
        pass
    except HTTPError as error:
        print(f"Setup failed (HTTP {error.code}). Check the private code with the administrator.")
        sys.exit(1)
    except Exception as error:
        print(f"Unable to start ({type(error).__name__}). Check your internet connection and Microsoft Edge.")
        sys.exit(1)
