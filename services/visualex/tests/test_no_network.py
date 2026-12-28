"""The suite's own guard (`conftest._no_network`): nothing leaves this computer, and a test that tried fails even
when the service went on without the source."""
import socket
import sys
from pathlib import Path

import aiohttp
import pytest
from bs4 import BeautifulSoup

from tests import conftest
from tests.conftest import SAVED_ACTS, act_index_page
from visualex_api.services.authorities.http import authorities_http_client
from visualex_api.services.decisions.http import decisions_http_client
from visualex_api.services.http_client import ThrottledHttpClient, http_client
from visualex_api.tools.exceptions import NetworkError
from visualex_api.tools.treextractor import parse_normattiva_tree


def asked():
    """What was asked so far, forgotten: these tests ask on purpose."""
    seen = list(conftest._asked)
    conftest._asked.clear()
    return seen


@pytest.mark.parametrize("client", [http_client, decisions_http_client, authorities_http_client])
@pytest.mark.parametrize("test", ["the first", "the next, in an event loop of its own"])
async def test_a_request_through_a_shared_client_is_refused_and_noted(test, client):
    with pytest.raises(NetworkError):
        await client.request("GET", "https://www.normattiva.it/", source="normattiva", max_retries=0)
    assert asked() == ["www.normattiva.it"]


def test_every_shared_client_starts_anew():
    """The ones `_shared_clients_start_anew` names are all there are."""
    import app  # noqa: F401  (the whole service)

    found = {id(value) for name, module in list(sys.modules.items()) if name.startswith("visualex_api")
             for value in list(vars(module).values()) if isinstance(value, ThrottledHttpClient)}
    assert found == {id(http_client), id(decisions_http_client), id(authorities_http_client)}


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


def test_so_is_a_datagram_and_an_old_lookup():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as one, pytest.raises(OSError):
        one.sendto(b"x", ("192.0.2.1", 53))
    with pytest.raises(OSError):
        socket.gethostbyname("example.test")
    assert asked() == ["192.0.2.1", "example.test"]


@pytest.mark.parametrize("call, before", [("connect", ()), ("connect_ex", ()), ("sendto", (b"x",)), ("sendmsg", ([b"x"], [], 0))])
def test_so_is_a_name_given_to_a_socket_before_it_is_looked_up(call, before):
    """A name no lookup can carry: were it looked up first, the error would be another and nothing noted."""
    name = "x" * 70 + ".test"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as one:
        if not hasattr(one, call):
            pytest.skip("not on this system")
        with pytest.raises(OSError, match="no network"):
            getattr(one, call)(*before, (name, 443))
    assert asked() == [name]


def test_so_is_the_name_of_an_address():
    with pytest.raises(OSError):
        socket.getnameinfo(("192.0.2.1", 443), 0)
    assert asked() == ["192.0.2.1"]


def test_the_caches_on_disk_are_this_run_s_own(pytestconfig):
    from visualex_api.tools.config import DATA_PATH

    if conftest._runs_live(pytestconfig.getoption("markexpr")):
        pytest.skip("a run of the live tests keeps the real ones")
    assert DATA_PATH == Path(pytestconfig._visualex_data.name).resolve()


def test_a_test_that_undoes_its_patches_is_still_held(monkeypatch):
    monkeypatch.undo()
    with pytest.raises(OSError):
        socket.getaddrinfo("example.test", 443)
    assert asked() == ["example.test"]


def test_this_computer_can_be_reached():
    with socket.create_server(("127.0.0.1", 0)) as server:
        socket.create_connection(("localhost", server.getsockname()[1]), timeout=5).close()
    assert asked() == []


@pytest.mark.parametrize("host", [None, "", b"localhost", "127.0.0.2", "::1", "::ffff:127.0.0.1", "0.0.0.0", socket.gethostname()])
def test_a_name_of_this_computer_is_not_outside(host):
    assert not conftest._is_outside(host)


@pytest.mark.parametrize("host", ["example.test", b"example.test", "192.0.2.1", "::ffff:192.0.2.1", "localhost.example.test"])
def test_any_other_is(host):
    assert conftest._is_outside(host)


ASK = """
import socket
import pytest

def ask():
    try:
        socket.getaddrinfo("example.test", 443)
    except OSError:
        pass
"""


def test_a_test_that_asked_fails_even_if_it_passed(pytester_like_run):
    done = pytester_like_run(ASK + """
def test_goes_on_without_the_source():
    ask()
""")
    assert "1 passed, 1 error" in done.stdout and "asked the network for ['example.test']" in done.stdout


def test_a_module_s_fixture_that_asked_fails_the_test_after_it(pytester_like_run):
    done = pytester_like_run(ASK + """
@pytest.fixture(scope="module")
def prepared():
    ask()

def test_uses_it(prepared):
    pass
""")
    assert "1 passed, 1 error" in done.stdout


def test_what_is_asked_after_the_last_test_fails_the_run(pytester_like_run):
    done = pytester_like_run(ASK + """
@pytest.fixture(scope="module")
def prepared():
    yield
    ask()

def test_uses_it(prepared):
    pass
""")
    assert done.returncode == 1 and "asked the network for ['example.test'] outside a test" in done.stdout


def test_a_live_test_and_its_module_s_fixture_are_let_through(pytester_like_run):
    done = pytester_like_run("""
import pytest
from tests import conftest

@pytest.fixture(scope="module")
def prepared():
    return conftest._live

@pytest.mark.live
def test_live(prepared):
    assert prepared and conftest._live

def test_the_next_one_is_not():
    assert not conftest._live
""")
    assert done.returncode == 0, done.stdout


@pytest.mark.parametrize("markexpr, live", [("not live", False), ("", False), ("live", True), ("live and not slow", True)])
def test_only_a_run_of_the_live_tests_keeps_the_real_caches(markexpr, live):
    assert conftest._runs_live(markexpr) is live


@pytest.fixture
def pytester_like_run(tmp_path):
    """A small test file run by a pytest of its own, with this suite's conftest."""
    import subprocess
    import sys

    def run(source):
        here = Path(__file__).parent
        (tmp_path / "conftest.py").write_text(
            "from tests.conftest import _no_network, pytest_runtest_protocol, pytest_sessionfinish  # noqa: F401\n")
        (tmp_path / "test_one.py").write_text(source)
        return subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--rootdir", str(tmp_path), str(tmp_path)],
                              cwd=here.parent, capture_output=True, text=True, timeout=120)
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
