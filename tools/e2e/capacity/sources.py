"""The Python API with Normattiva faked under its HTTP client: no request leaves this machine.

The queues, the pauses, the parsing and the caches are the real ones; only the network is not. A page
takes as long as Normattiva was measured to take (T133: about 2.5 s per MB for a whole page, 0.2-0.5 s
for one article). The page is the repository's fixture of the codice civile (2.6 MB, with its index).
Any other address is a 404 after half a second.

Run by `run.py`; from services/visualex, with VISUALEX_DATA_DIR on a folder to throw away.
"""
import asyncio
import json
import os
import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
API = ROOT / "services" / "visualex"
sys.path.insert(0, str(API))
os.chdir(os.environ["VISUALEX_DATA_DIR"])

from visualex_api.services import http_client as http_module  # noqa: E402
from visualex_api.services import normattiva_fragments as fragments  # noqa: E402

PAGE = (API / "tests/fixtures/normattiva/attachment.html").read_text(encoding="utf-8")
LABELS = {path: re.sub(r"^art\.?\s*", "", re.sub(r"<[^>]+>", "", label).strip(), flags=re.I)
          for path, label in fragments._ANCHOR.findall(PAGE)}
WORDS = ("Il contratto obbliga le parti secondo quanto in esso è espresso e secondo le conseguenze che ne "
         "derivano per legge, ai sensi dell'articolo 1375 e della legge 7 agosto 1990, n. 241. ")
COUNTS = {"whole": 0, "fragment": 0, "other": 0}


FRAGMENT = (API / "tests/fixtures/normattiva/art2043_cc_fragment.html").read_text(encoding="utf-8")
TEXT = re.search(r"Qualunque fatto.*?il danno\.", FRAGMENT, re.S).group(0)


def article(label: str) -> str:
    # Ordinary articles: about 900 characters on average, a few much longer.
    return FRAGMENT.replace(TEXT, WORDS * random.choice((2, 3, 4, 5, 6, 12))).replace("2043", label)


class Answer:
    def __init__(self, url: str):
        self.url, self.status, self.headers, self.body = url, 200, {"Content-Type": "text/html"}, ""

    async def __aenter__(self):
        path = self.url.split("normattiva.it", 1)[-1]
        if path in LABELS:
            COUNTS["fragment"] += 1
            await asyncio.sleep(random.uniform(0.2, 0.5))
            self.body = article(LABELS[path])
        elif "~art" in self.url and "262" in self.url:
            COUNTS["whole"] += 1
            await asyncio.sleep(random.uniform(4.5, 7.5))
            self.body = PAGE
        else:
            COUNTS["other"] += 1
            await asyncio.sleep(0.5)
            self.status = 404
        return self

    async def __aexit__(self, *exc):
        return False

    async def text(self, encoding=None):
        return self.body

    async def read(self):
        return self.body.encode()

    def raise_for_status(self):
        pass


class Session:
    closed = False

    def request(self, method, url, **kwargs):
        return Answer(str(url))

    def get(self, url, **kwargs):
        return Answer(str(url))

    async def close(self):
        self.closed = True


http_module.new_session = lambda **kwargs: Session()
fragments.new_session = lambda **kwargs: Session()

from app import NormaController  # noqa: E402

app = NormaController().app


@app.route("/_capacity")
async def counts():
    return json.dumps(COUNTS)


if __name__ == "__main__":
    from hypercorn.asyncio import serve
    from hypercorn.config import Config

    config = Config()
    config.bind = [f"127.0.0.1:{os.environ['PORT']}"]
    asyncio.run(serve(app, config))
