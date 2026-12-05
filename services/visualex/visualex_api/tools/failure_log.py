"""What a log line says about a failure: its class and where it was raised.

Never its message. An exception's words quote what raised it: the address of the norm asked for
(aiohttp's errors carry the URL), the words of a search (a source's URL holds the query), a line
of a text. The log of this service keeps the route, the outcome and counts, never what a request
asked for (services/visualex/CLAUDE.md, «What the log holds»). A traceback ends with the
message too, so a request's failure is logged with these fields and not with `exc_info`.
"""
import os
import traceback

# Enough to tell the route's line from the one that raised, through a wrapper or two.
MAX_FRAMES = 6


def failure(exc: BaseException) -> dict:
    """`error_type` and `where` for a log line: the exception's class and the frames it crossed,
    innermost last, each as «file:line function»."""
    fields = {"error_type": type(exc).__name__}
    frames = traceback.extract_tb(exc.__traceback__)[-MAX_FRAMES:]
    if frames:
        fields["where"] = " > ".join(
            f"{os.path.basename(frame.filename)}:{frame.lineno} {frame.name}" for frame in frames
        )
    return fields
