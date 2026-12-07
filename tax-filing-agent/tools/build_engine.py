"""Build the files the Tax Filing Agent web page loads: the agent's Python code as one zip,
and the two synthetic sample workbooks.

    python tax-filing-agent/tools/build_engine.py --repo /path/to/Tax-Filing-Agent

--repo is a checkout of github.com/mligamari/Tax-Filing-Agent that contains
taxfiling/demo/app.py (the local demo app). The script writes:

    tax-filing-agent/engine/taxfiling-web.zip   taxfiling package + openpyxl + et_xmlfile +
                                                 the example submitter files + web_bridge.py
    tax-filing-agent/engine/manifest.json       where every part came from, with SHA-256s
    tax-filing-agent/samples/*.xlsx             the sample workbooks offered for download

openpyxl and et_xmlfile are pure-Python wheels from PyPI, pinned by version and SHA-256 below,
so the page needs nothing from the Python package index at run time. The zip is written with
fixed timestamps, so the same inputs give the same bytes.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAGE = HERE.parent
ENGINE = PAGE / "engine"
SAMPLES = PAGE / "samples"

WHEELS = {  # PyPI file name -> SHA-256 published on pypi.org
    "openpyxl-3.1.5-py2.py3-none-any.whl": "5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2",
    "et_xmlfile-2.0.0-py3-none-any.whl": "7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa",
}
PYODIDE_VERSION = "0.29.5"   # keep in step with agent.js
FIXED_TIME = (2026, 1, 1, 0, 0, 0)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def git(repo: Path, *args: str) -> str:
    try:
        return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True,
                              text=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def wheels(folder: Path | None) -> dict[str, bytes]:
    if folder is None:
        folder = Path(tempfile.mkdtemp(prefix="wheels-"))
        specs = [name.split("-")[0] + "==" + name.split("-")[1] for name in WHEELS]
        subprocess.run([sys.executable, "-m", "pip", "download", "--no-deps", "--only-binary=:all:",
                        "-d", str(folder), *specs], check=True)
    out = {}
    for name, digest in WHEELS.items():
        data = (folder / name).read_bytes()
        if sha256(data) != digest:
            sys.exit(f"{name}: SHA-256 does not match the pinned value; refusing to bundle it")
        out[name] = data
    return out


def package_files(repo: Path) -> dict[str, bytes]:
    """The taxfiling package as the web page needs it: no local web server, no static files."""
    files = {}
    for path in sorted((repo / "taxfiling").rglob("*")):
        rel = path.relative_to(repo).as_posix()
        if path.is_dir() or "__pycache__" in rel or path.suffix in (".pyc", ".pyo"):
            continue
        if rel.startswith("taxfiling/demo/static/") or rel == "taxfiling/demo/server.py":
            continue
        files[rel] = path.read_bytes()
    for year in (2025, 2026):
        rel = f"examples/va_{year}/submitter.json"
        files[rel] = (repo / rel).read_bytes()
    return files


def write_zip(files: dict[str, bytes], keep_order: list[str] | None = None) -> bytes:
    """A zip with fixed timestamps. keep_order keeps an .xlsx's own part order (Excel expects
    [Content_Types].xml first)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name in keep_order or sorted(files):
            info = zipfile.ZipInfo(name, FIXED_TIME)
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, files[name])
    return buf.getvalue()


def messy_sample(repo: Path, out: Path) -> list[str]:
    """The repository's messy payroll export, plus the Excel damage the agent repairs.

    The repository's version stores SSNs and ZIP codes as numbers, but none of its made-up
    SSNs or Virginia ZIP codes start with 0, so nothing is lost. Here two SSNs start with 0
    and one employee lives at a ZIP code that starts with 0, so the visitor sees the agent
    notice the dropped zeros and restore them."""
    from openpyxl import load_workbook

    wb = load_workbook(repo / "examples/va_2025_messy/w2_2025_va_messy.xlsx")
    ws = wb["YE Export"]
    header_row = 4
    col = {c.value: c.column for c in ws[header_row] if c.value}
    rows = {ws.cell(r, col["Emp ID"]).value: r for r in range(header_row + 1, ws.max_row + 1)}
    changes = []
    for emp in ("00005", "00027"):                       # SSN area 0xx, stored as a number
        cell = ws.cell(rows[emp], col["Social Sec #"])
        digits = f"{int(cell.value):09d}"
        cell.value = int("0" + digits[1:])
        changes.append(f"employee {emp}: SSN now starts with 0 (stored as a number, so Excel shows 8 digits)")
    r = rows["00041"]                                    # a ZIP code that starts with 0
    ws.cell(r, col["City"]).value = "Boston"
    ws.cell(r, col["St"]).value = "MA"
    ws.cell(r, col["Zip Code"]).value = 2134             # 02134, stored as a number
    changes.append("employee 00041: lives in Boston, MA 02134 (stored as the number 2134)")
    stamp = dt.datetime(2026, 1, 1)
    wb.properties.created = wb.properties.modified = stamp
    buf = io.BytesIO()
    wb.save(buf)
    with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as z:      # fixed times: same bytes every build
        out.write_bytes(write_zip({name: z.read(name) for name in z.namelist()}, keep_order=z.namelist()))
    return changes


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo", type=Path, required=True, help="checkout of mligamari/Tax-Filing-Agent")
    ap.add_argument("--wheels", type=Path, help="folder that already holds the two wheels (else pip downloads them)")
    ap.add_argument("--note", default="", help="where the checkout's code comes from, for the manifest "
                                                "(e.g. which pull requests it includes)")
    args = ap.parse_args()
    repo = args.repo.resolve()
    if not (repo / "taxfiling/demo/app.py").exists():
        sys.exit(f"{repo} has no taxfiling/demo/app.py (the local demo app); use a checkout that has it")

    files = package_files(repo)
    files["web_bridge.py"] = (HERE / "web_bridge.py").read_bytes()
    wheel_data = wheels(args.wheels)
    for data in wheel_data.values():
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for name in z.namelist():
                if not name.endswith("/"):
                    files[name] = z.read(name)

    ENGINE.mkdir(exist_ok=True)
    SAMPLES.mkdir(exist_ok=True)
    bundle = write_zip(files)
    (ENGINE / "taxfiling-web.zip").write_bytes(bundle)

    tidy = SAMPLES / "w2_2025_va_synthetic.xlsx"
    shutil.copyfile(repo / "examples/va_2025/w2_2025_va_synthetic.xlsx", tidy)
    messy = SAMPLES / "payroll_export_2025_va_messy.xlsx"
    changes = messy_sample(repo, messy)

    manifest = {
        "built": "tax-filing-agent/tools/build_engine.py",
        "source": {
            "repository": "https://github.com/mligamari/Tax-Filing-Agent",
            "commit": git(repo, "rev-parse", "HEAD"),
            "description": git(repo, "log", "-1", "--format=%s"),
            "parents": git(repo, "log", "-1", "--format=%P").split(),
            "note": args.note,
        },
        "pyodide": PYODIDE_VERSION,
        "wheels": WHEELS,
        "bundle": {"file": "engine/taxfiling-web.zip", "sha256": sha256(bundle), "files": len(files)},
        "samples": {
            tidy.name: {"sha256": sha256(tidy.read_bytes()),
                        "from": "examples/va_2025/w2_2025_va_synthetic.xlsx (unchanged)"},
            messy.name: {"sha256": sha256(messy.read_bytes()),
                         "from": "examples/va_2025_messy/w2_2025_va_messy.xlsx", "changes": changes},
        },
    }
    (ENGINE / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"wrote {ENGINE / 'taxfiling-web.zip'} ({len(bundle):,} bytes, {len(files)} files)")
    print(f"wrote {tidy.name} and {messy.name}")


if __name__ == "__main__":
    main()
