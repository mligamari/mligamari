"""The bridge between the Tax Filing Agent web page and the agent's Python code.

The page runs Python in the visitor's browser (Pyodide). This module is the only thing the
page calls. It wraps the same demo pipeline the agent's local app uses
(taxfiling/demo/app.py): read the workbook, propose a column mapping with the offline header
rules, then write the file and re-read it with the round-trip checker.

Every function returns JSON text: {"ok": true, "result": ...} or {"ok": false, "error": ...}.
Nothing here uses the network. The Claude mapping mode is not offered on a public web page,
because it would need an API key in the page.
"""
from __future__ import annotations

import json

from taxfiling.demo.app import OUTPUTS, YEARS, Demo, DemoError

_demo = Demo()


def _ok(result) -> str:
    return json.dumps({"ok": True, "result": result}, default=str)


def _fail(message: str, audit=None) -> str:
    return json.dumps({"ok": False, "error": message, "audit": audit}, default=str)


def _guard(fn, *args) -> str:
    try:
        return _ok(fn(*args))
    except DemoError as exc:
        return _fail(str(exc), exc.audit)
    except Exception as exc:  # shown to the visitor instead of a silent failure
        return _fail(f"Unexpected problem ({type(exc).__name__}): {exc}")


def options() -> str:
    return _ok({"years": list(YEARS),
                "outputs": [{"key": k, **v} for k, v in OUTPUTS.items()]})


def open_workbook(data, name: str) -> str:
    """data: the file's bytes (a JavaScript Uint8Array or Python bytes)."""
    raw = bytes(data.to_py()) if hasattr(data, "to_py") else bytes(data)
    return _guard(_demo.open_upload, raw, str(name))


def propose(session: str) -> str:
    return _guard(_demo.propose, str(session), "none")


def build(session: str, choice_json: str) -> str:
    return _guard(_demo.build, str(session), json.loads(choice_json))


def download(session: str, download_id: str):
    """The finished file's bytes (handed to the page to save)."""
    _, data = _demo.download(str(session), str(download_id))
    return data
