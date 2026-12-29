"""How many people at once the online stack holds (spec 2026-12-23-signup-seats-design, §6).

    services/visualex/.venv/bin/python tools/e2e/capacity/run.py --users 50,200 --seconds 60

Starts a stack to throw away (Postgres and Redis in containers of its own, the built server, the Python API with its
sources faked, a stand-in for citex) on ports of its own, runs people who read, search, write and study, and measures
what each process spends. Never the development stack, never production, never a source: see `sources.py`.

What it gives is processor time per person, which carries over to another machine by its speed; the latencies are this
machine's. Build the server first (`npm --prefix apps/server run build`). Needs Docker.
"""
import argparse
import asyncio
import json
import os
import random
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import uuid
from collections import defaultdict
from pathlib import Path

import aiohttp
from aiohttp import web

ROOT = Path(__file__).resolve().parents[3]
SERVER = ROOT / "apps" / "server"
NAME = f"lexcraft-capacity-{os.getpid()}"
PG, REDIS, NODE, API, CITEX = 55439, 55440, 55441, 55442, 55443
DB = f"postgresql://postgres:capacity@127.0.0.1:{PG}/capacity"
JWT = "capacity-only-secret-" + uuid.uuid4().hex
# citex on the deployment host: 13 s for 5,250 characters, one text at a time (compose.citex.yml).
CITEX_CHARS_PER_SECOND = 400
THINK = 15.0          # seconds between two actions of one person, on average
POPULAR = [str(n) for n in (1175, 1218, 1223, 1321, 1337, 1362, 1372, 1375, 1418, 1453, 1455, 1460, 1470, 1571, 2043, 2049,
                            2051, 2054, 2059, 2697)]
# What a person does, and how often: (action, weight).
MIX = [("read", 50), ("search", 12), ("dossier", 13), ("note", 9), ("forum", 8), ("learn", 8)]


def sh(*args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, text=True, **kwargs).stdout.strip()


def cpu_of(pid: int) -> float:
    """Processor seconds a process has used."""
    field = sh("ps", "-o", "cputime=", "-p", str(pid)).replace("-", ":")
    total = 0.0
    for part in field.split(":"):
        total = total * 60 + float(part)
    return total


def cpu_of_container(name: str) -> float:
    stat = sh("docker", "exec", name, "cat", "/sys/fs/cgroup/cpu.stat")
    return int(stat.split()[1]) / 1e6


def rss_mb(pid: int) -> float:
    return int(sh("ps", "-o", "rss=", "-p", str(pid))) / 1024


class Citex:
    """citex's place: one text at a time, as slow as on the deployment host. Its processor time is not measured here."""

    def __init__(self):
        self.lock, self.busy, self.texts = asyncio.Lock(), 0.0, 0
        self.engine = {"name": "citex", "version": "0", "tables": "0", "id": "capacity"}

    async def extract(self, request):
        body = await request.json()
        async with self.lock:
            seconds = len(body["text"]) / CITEX_CHARS_PER_SECOND
            self.busy += seconds
            self.texts += 1
            await asyncio.sleep(seconds)
        return web.json_response({"contract": "citex-service/1", "engine": self.engine, "spans": []})

    async def health(self, _request):
        return web.json_response({"contract": "citex-service/1", "engine": self.engine})

    async def start(self):
        app = web.Application(client_max_size=10**7)
        app.router.add_post("/extract", self.extract)
        app.router.add_get("/health", self.health)
        runner = web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", CITEX).start()


class Meter:
    def __init__(self):
        self.times, self.failures = defaultdict(list), defaultdict(int)


class Person:
    def __init__(self, index, token, http, meter):
        self.i, self.http, self.meter = index, http, meter
        self.headers = {"Authorization": f"Bearer {token}", "X-VisuaLex-Client": "web",
                        "X-Forwarded-For": f"198.18.{index // 250}.{index % 250 + 1}"}
        self.acts = 0

    async def call(self, kind, method, path, body=None, api=False):
        started = time.monotonic()
        try:
            if api:  # the ingress asks the server first, for every request to the sources
                async with self.http.get(f"http://127.0.0.1:{NODE}/api/auth/verify", headers={
                        **self.headers, "X-Forwarded-Uri": path, "X-Forwarded-Method": method}) as gate:
                    if gate.status >= 300:
                        self.meter.failures[f"{kind} gate {gate.status}"] += 1
                        return None
            base = f"http://127.0.0.1:{API if api else NODE}"
            async with self.http.request(method, base + path, json=body, headers=self.headers) as answer:
                text = await answer.text()
                if answer.status >= 400:
                    self.meter.failures[f"{kind} {answer.status}"] += 1
                    return None
        except (aiohttp.ClientError, asyncio.TimeoutError) as error:
            self.meter.failures[f"{kind} {type(error).__name__}"] += 1
            return None
        self.meter.times[kind].append(time.monotonic() - started)
        return text

    async def read(self):
        # Six in ten readings are of articles everyone reads (the cache has them); the others of any article.
        warm = random.random() < 0.6
        number = random.choice(POPULAR) if warm else str(random.randint(1, 2900))
        norm = {"act_type": "codice civile", "article": number, "version": "vigente"}
        text = await self.call("article (popular)" if warm else "article (any)", "POST", "/stream_article_text", norm, api=True)
        key = f"codice civile::::{number}"
        jobs = [self.call("notes", "GET", f"/api/annotations?normaKey={key}"),
                self.call("notes", "GET", f"/api/highlights?normaKey={key}"),
                self.call("discussions", "GET", f"/api/article-discussions?normaKey={key}&articleId={number}"),
                self.call("history", "POST", "/api/history", {"act_type": "codice civile", "article": number}),
                self.call("links", "POST", "/fetch_norm_links", {"norms": [
                    {"act_type": "codice civile", "article": "1375"}]}, api=True)]
        await asyncio.gather(*jobs)
        try:
            sha = json.loads((text or "").splitlines()[0]).get("article_text_sha256")
        except (ValueError, IndexError):
            sha = None
        if sha:
            # The page shows its text at once: citex's links come when they come.
            await self.call("citex", "POST", "/extract_citations_spans",
                            {"contract": "citations/1", "items": [{"sha256": sha, "context": {"surface": "article"}}]}, api=True)

    async def search(self):
        query = random.choice(("art 2043 cc", "art. 1375 codice civile", "l. 241/1990 art 3", "responsabilità medica"))
        for end in range(6, len(query) + 1, 5):
            await self.call("search field", "POST", "/parse_query", {"query": query[:end]}, api=True)

    async def dossier(self):
        await self.call("dossiers", "GET", "/api/dossiers")
        made = await self.call("dossiers", "POST", "/api/dossiers", {"name": f"Prova {self.i}-{self.acts}", "tags": []})
        if made:
            await self.call("dossiers", "POST", f"/api/dossiers/{json.loads(made)['id']}/items", {
                "itemType": "norm", "title": "Art. 2043 c.c.",
                "content": {"tipo_atto": "codice civile", "numero_articolo": "2043"}})

    async def note(self):
        number = random.choice(POPULAR)
        await self.call("notes", "POST", "/api/annotations", {
            "normaKey": f"codice civile::::{number}", "content": "Nota di prova. " * 20, "annotationType": "note"})

    async def forum(self):
        await self.call("forum", "GET", "/api/article-discussions/feed")
        await self.call("forum", "GET", "/api/forum/communities")
        await self.call("forum", "GET", "/api/shared-environments")

    async def learn(self):
        await self.call("learn", "GET", "/api/lingo/cards")
        await self.call("learn", "GET", "/api/lingo/comunita")

    async def live(self, until):
        await asyncio.sleep(random.uniform(0, THINK))
        polled = 0.0
        while time.monotonic() < until:
            if time.monotonic() - polled > 30:
                polled = time.monotonic()
                await self.call("notifications", "GET", "/api/forum/notifications")
            self.acts += 1
            await getattr(self, random.choices([a for a, _ in MIX], [w for _, w in MIX])[0])()
            await asyncio.sleep(random.expovariate(1 / THINK))


async def answers(url, http, tries=120):
    for _ in range(tries):
        try:
            async with http.get(url) as response:
                if response.status < 500:
                    return
        except aiohttp.ClientError:
            pass
        await asyncio.sleep(0.5)
    raise SystemExit(f"{url} never answered")


def seed(count: int) -> list[str]:
    ids = [str(uuid.uuid4()) for _ in range(count)]
    rows = ",".join(f"('{i}','capacity{n}@example.test','capacity{n}','x',true,true,now())" for n, i in enumerate(ids))
    sql = f'INSERT INTO users (id,email,username,password,is_active,is_verified,updated_at) VALUES {rows};'
    subprocess.run(["docker", "exec", "-i", f"{NAME}-pg", "psql", "-q", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "capacity"],
                   input=sql, text=True, check=True)
    script = ("const j=require('jsonwebtoken');const ids=JSON.parse(require('fs').readFileSync(0));"
              "console.log(JSON.stringify(ids.map((i,n)=>j.sign({userId:i,email:`capacity${n}@example.test`,type:'access',tv:0},"
              "process.env.JWT_SECRET,{expiresIn:'2h'}))))")
    return json.loads(subprocess.run(["node", "-e", script], input=json.dumps(ids), text=True, check=True, cwd=SERVER,
                                     capture_output=True, env={**os.environ, "JWT_SECRET": JWT}).stdout)


async def main(steps: list[int], seconds: int):
    scratch = Path(tempfile.mkdtemp(prefix="lexcraft-capacity-"))
    processes, results = [], []
    base = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "LANG", "TMPDIR")}
    try:
        sh("docker", "run", "-d", "--rm", "--name", f"{NAME}-pg", "-p", f"127.0.0.1:{PG}:5432", "-e",
           "POSTGRES_PASSWORD=capacity", "-e", "POSTGRES_DB=capacity", "--tmpfs", "/var/lib/postgresql/data",
           "postgres:16-alpine")
        sh("docker", "run", "-d", "--rm", "--name", f"{NAME}-redis", "-p", f"127.0.0.1:{REDIS}:6379", "redis:7-alpine")
        for _ in range(60):
            if subprocess.run(["docker", "exec", f"{NAME}-pg", "psql", "-h", "127.0.0.1", "-U", "postgres", "-c", "select 1", "capacity"],
                              capture_output=True).returncode == 0:
                break
            await asyncio.sleep(0.5)
        sh("npx", "prisma", "migrate", "deploy", cwd=SERVER, env={**base, "DATABASE_URL": DB})
        tokens = seed(max(steps))

        citex = Citex()
        await citex.start()
        (scratch / "data").mkdir()
        log = open(scratch / "node.log", "w"), open(scratch / "api.log", "w")
        node = subprocess.Popen(["node", "dist/index.js"], cwd=SERVER, stdout=log[0], stderr=log[0], env={
            **base, "NODE_ENV": "production", "PORT": str(NODE), "DATABASE_URL": DB, "JWT_SECRET": JWT, "REDIS_ENABLED": "true",
            "REDIS_URL": f"redis://127.0.0.1:{REDIS}/0", "MERLT_ENABLED": "false", "OAUTH_DELEGATION_SECRET": uuid.uuid4().hex * 2,
            "LEGAL_API_URL": f"http://127.0.0.1:{API}", "ALLOWED_ORIGINS": f"http://127.0.0.1:{NODE}",
            # The caps on one address do not count here: every person has an address of their own.
            "TRUST_PROXY": "loopback"})
        api = subprocess.Popen([sys.executable, str(Path(__file__).with_name("sources.py"))], stdout=log[1], stderr=log[1], env={
            **base, "PORT": str(API), "VISUALEX_DATA_DIR": str(scratch / "data"), "VISUALEX_LOG_FILE": "", "TRUSTED_PROXIES": "1",
            "REDIS_ENABLED": "false", "CITEX_ENABLED": "true", "CITEX_URL": f"http://127.0.0.1:{CITEX}",
            "CITEX_SURFACES": "note,article,decision,community", "PYTHONUNBUFFERED": "1"})
        processes += [node, api]

        async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=0),
                                         timeout=aiohttp.ClientTimeout(total=120)) as http:
            await answers(f"http://127.0.0.1:{NODE}/api/health", http)
            await answers(f"http://127.0.0.1:{API}/health", http)
            warm = Person(0, tokens[0], http, Meter())
            for number in POPULAR:
                await warm.call("warm", "POST", "/stream_article_text",
                                {"act_type": "codice civile", "article": number, "version": "vigente"}, api=True)
            for count in steps:
                meter = Meter()
                people = [Person(i, tokens[i], http, meter) for i in range(count)]
                read = lambda: {"server": cpu_of(node.pid), "api": cpu_of(api.pid),
                                "postgres": cpu_of_container(f"{NAME}-pg"), "redis": cpu_of_container(f"{NAME}-redis")}
                before, busy, texts, start = read(), citex.busy, citex.texts, time.monotonic()
                async with http.get(f"http://127.0.0.1:{API}/_capacity") as r:
                    asked = json.loads(await r.text())
                tasks = [asyncio.create_task(p.live(start + seconds)) for p in people]
                await asyncio.sleep(seconds)
                after, elapsed = read(), time.monotonic() - start
                async with http.get(f"http://127.0.0.1:{API}/_capacity") as r:
                    asked = {k: v - asked[k] for k, v in json.loads(await r.text()).items()}
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                results.append(result := {
                    "people": count, "seconds": round(elapsed), "actions": sum(p.acts for p in people),
                    "load_before_and_after": os.getloadavg()[0],
                    "cpu_percent_of_one": {k: round((after[k] - before[k]) / elapsed * 100, 1) for k in after},
                    "memory_mb": {"server": round(rss_mb(node.pid)), "api": round(rss_mb(api.pid))},
                    "asked_of_normattiva": asked,
                    "citex": {"texts_done": citex.texts - texts, "seconds_of_reading_started": round(citex.busy - busy)},
                    "ms": {k: {"n": len(v), "p50": round(statistics.median(v) * 1000),
                               "p95": round(sorted(v)[int(len(v) * 0.95)] * 1000)} for k, v in sorted(meter.times.items())},
                    "failures": dict(meter.failures)})
                print(json.dumps(result, ensure_ascii=False), flush=True)
    finally:
        for process in processes:
            process.terminate()
        for process in processes:
            try:
                process.wait(10)
            except subprocess.TimeoutExpired:
                process.kill()
        for part in ("pg", "redis"):
            subprocess.run(["docker", "rm", "-f", f"{NAME}-{part}"], capture_output=True)
        if results:
            shutil.rmtree(scratch, ignore_errors=True)
        else:
            print(f"logs kept in {scratch}", file=sys.stderr)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--users", default="50")
    parser.add_argument("--seconds", type=int, default=60)
    options = parser.parse_args()
    asyncio.run(main([int(n) for n in options.users.split(",")], options.seconds))
