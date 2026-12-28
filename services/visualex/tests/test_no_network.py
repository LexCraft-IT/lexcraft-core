"""The suite's own guard (`conftest._no_network`): nothing leaves this computer, and a test that tried fails even
when the service went on without the source."""
import socket

import aiohttp
import pytest
from bs4 import BeautifulSoup

from tests import conftest
from tests.conftest import SAVED_ACTS, act_index_page
from visualex_api.services.http_client import http_client
from visualex_api.tools.exceptions import NetworkError
from visualex_api.tools.treextractor import parse_normattiva_tree


def asked():
    """What was asked so far, forgotten: these tests ask on purpose."""
    seen = list(conftest._asked)
    conftest._asked.clear()
    return seen


async def test_a_request_through_the_shared_client_is_refused_and_noted():
    with pytest.raises(NetworkError):
        await http_client.request("GET", "https://www.normattiva.it/", source="normattiva", max_retries=0)
    assert asked() == ["www.normattiva.it"]


async def test_so_is_one_through_a_session_of_its_own():
    async with aiohttp.ClientSession() as session:
        with pytest.raises(aiohttp.ClientError):
            await session.get("https://example.test/")
    assert asked()


@pytest.mark.parametrize("call", ["connect", "connect_ex"])
def test_so_is_an_address_that_needs_no_name(call):
    with socket.socket() as one, pytest.raises(OSError):
        getattr(one, call)(("192.0.2.1", 443))
    assert asked() == ["192.0.2.1"]


def test_this_computer_can_be_reached():
    with socket.create_server(("127.0.0.1", 0)) as server:
        socket.create_connection(("localhost", server.getsockname()[1]), timeout=5).close()
    assert asked() == []


def test_a_test_that_asked_fails_even_if_it_passed(pytester_like_run):
    done = pytester_like_run("""
        import socket
        def test_goes_on_without_the_source():
            try:
                socket.getaddrinfo("example.test", 443)
            except OSError:
                pass
    """)
    assert "1 passed, 1 error" in done and "asked the network for ['example.test']" in done


@pytest.fixture
def pytester_like_run(tmp_path):
    """A small test file run by a pytest of its own, with this suite's conftest."""
    import subprocess
    import sys
    import textwrap
    from pathlib import Path

    def run(source):
        here = Path(__file__).parent
        (tmp_path / "conftest.py").write_text("from tests.conftest import _no_network  # noqa: F401\n")
        (tmp_path / "test_one.py").write_text(textwrap.dedent(source))
        return subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--rootdir", str(tmp_path), str(tmp_path)],
                              cwd=here.parent, capture_output=True, text=True, timeout=120).stdout
    return run


async def test_an_act_with_no_saved_page_is_refused_and_noted(normattiva_pages):
    url = "https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1999-01-01;1"
    with pytest.raises(NetworkError):
        await http_client.request("GET", url, source="normattiva", max_retries=0)
    assert asked() == [url]


def _articles(page):
    tree = parse_normattiva_tree(BeautifulSoup(page, "html.parser"), "https://www.normattiva.it/uri-res/N2Ls?urn:x", False, True, True)
    return [(entry["numero"], entry["allegato"]) for entry in tree[0] if isinstance(entry, dict)]


@pytest.mark.parametrize("act", SAVED_ACTS)
def test_a_saved_page_carries_its_act_s_index(act):
    assert len(_articles(SAVED_ACTS[act].read_text(encoding="utf-8"))) > 20


def test_an_invented_index_reads_as_the_tree_it_was_made_from():
    rows = [("1", None), ("21 nonies", None), ("1", "2"), ("135 sex decies", "2")]
    assert _articles(act_index_page(([{"numero": n, "allegato": a} for n, a in rows], 4, {}))) == rows
