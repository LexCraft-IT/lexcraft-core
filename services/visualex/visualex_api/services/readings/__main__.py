"""Reading the counts out (design 2026-12-15-norm-reading-counts §3).

    python -m visualex_api.services.readings top --day YYYY-MM-DD [--limit 200] [--store FILE]
    python -m visualex_api.services.readings month --month YYYY-MM [--store FILE]
    python -m visualex_api.services.readings backup --to FILE [--store FILE]

Run from `services/visualex`. Both write to standard output and hold only the rows read by at least
three readers in their day; the floor is not an argument. `backup` writes a consistent copy of the
whole store, for the nightly copy.
"""
from __future__ import annotations

import argparse
import re
import sys
from datetime import date, timedelta
from pathlib import Path

from . import store


def _day(value: str) -> str:
    if value == "yesterday":
        return (date.fromisoformat(store.today()) - timedelta(days=1)).isoformat()
    return date.fromisoformat(value).isoformat()


def _month(value: str) -> str:
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", value):
        raise argparse.ArgumentTypeError("YYYY-MM")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m visualex_api.services.readings")
    sub = parser.add_subparsers(dest="command", required=True)
    top = sub.add_parser("top", help="the norms read most on a day, as JSON lines")
    top.add_argument("--day", type=_day, required=True, help="YYYY-MM-DD or 'yesterday' (Rome)")
    top.add_argument("--limit", type=int, default=200)
    month = sub.add_parser("month", help="a month's counts, as CSV")
    month.add_argument("--month", type=_month, required=True)
    copy = sub.add_parser("backup", help="a consistent copy of the whole store")
    copy.add_argument("--to", type=Path, required=True)
    for each in (top, month, copy):
        each.add_argument("--store", type=Path, default=None)
    args = parser.parse_args(argv)
    if args.command == "top":
        if args.limit < 1:
            parser.error("--limit must be at least 1")
        sys.stdout.write(store.top_lines(args.day, args.limit, args.store))
    elif args.command == "month":
        sys.stdout.write(store.month_csv(args.month, args.store))
    else:
        store.backup(args.to, args.store)
    return 0


if __name__ == "__main__":
    sys.exit(main())
