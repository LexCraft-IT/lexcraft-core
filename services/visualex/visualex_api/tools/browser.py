"""Playwright, imported only when a browser is needed (spec 2026-12-12-desktop-self-hosted-sources §2, G-765).

Two things need a browser: EUR-Lex's site when CELLAR does not have the act, and `/export_pdf`. The container ships
Playwright and its Chromium; the desktop app does not: they come on request, the first time one of the two is needed,
with their size said. Until then this service runs without them, and the two answer that the component is missing:
an EU act is read from CELLAR only, the PDF export says it needs the component.
"""
from __future__ import annotations


class BrowserUnavailable(Exception):
    """Playwright is not installed on this computer: the browser comes on request (G-765)."""


def async_playwright():
    """Playwright's `async_playwright()`, or `BrowserUnavailable` when the package is not there."""
    try:
        from playwright.async_api import async_playwright as factory
    except ImportError as exc:
        raise BrowserUnavailable("Playwright is not installed") from exc
    return factory()


def available() -> bool:
    """Whether Playwright can be imported here (it says nothing of Chromium's own files)."""
    try:
        import playwright.async_api  # noqa: F401
    except ImportError:
        return False
    return True
