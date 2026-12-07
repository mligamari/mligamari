# Tax Filing Agent page: how it works and how to update it

The page at `tax-filing-agent/` runs the agent's real Python code in the visitor's browser with
[Pyodide](https://pyodide.org) (Python compiled to WebAssembly). GitHub Pages only serves files,
so there is no server: the spreadsheet is read, mapped, written and checked on the visitor's
device. The page's Content Security Policy lets it contact only this site and the jsDelivr CDN
that serves Pyodide, so the browser itself blocks any attempt to send the spreadsheet elsewhere.

| File | What it is |
| --- | --- |
| `index.html`, `agent.css` | The page |
| `agent.js` | Loads Pyodide and the agent, runs the five demo steps |
| `engine/taxfiling-web.zip` | The agent's `taxfiling` package, openpyxl and et_xmlfile (pure-Python wheels from PyPI, pinned by SHA-256), the example submitter files and `web_bridge.py` |
| `engine/manifest.json` | Where each part of the zip came from, with SHA-256s |
| `samples/*.xlsx` | The synthetic workbooks visitors can download or use directly |
| `tools/web_bridge.py` | The few functions the page calls; wraps `taxfiling/demo/app.py` |
| `tools/build_engine.py` | Rebuilds `engine/` and `samples/` from a Tax-Filing-Agent checkout |

The mapping step uses the agent's offline header rules only. The Claude mode would need an API
key in the page, so it stays a feature of the local app.

## Rebuild after the agent changes

```bash
python tax-filing-agent/tools/build_engine.py --repo ../Tax-Filing-Agent \
    --note "main at <commit>"
```

The checkout must contain `taxfiling/demo/app.py`, the demo app from Tax-Filing-Agent pull
request #4, and for the ICESA option, the ICESA writer from pull request #8 (which includes #4).
Until those are merged, build from that branch and say so in `--note`. The build is reproducible: the same inputs give the same bytes.

To move to a newer Pyodide, change `PYODIDE_VERSION` in both `agent.js` and `build_engine.py`.

## Try it locally

```bash
python -m http.server 8000      # from the repository root
```

Then open http://localhost:8000/tax-filing-agent/.
