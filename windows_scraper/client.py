"""Small HTTP helper for the local block tests. Windows app source is in quieller/IlearnU-Scraper."""
import json
import re
from urllib.request import HTTPRedirectHandler, Request, build_opener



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
