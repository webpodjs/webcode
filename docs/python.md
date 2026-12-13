# Python

What a pod has for Python, and what the Python extensions do with it.

## The pod's Pythons

The `node-fast` image has no Python. WebCode registers WebPod's tool packages in the pod (`compat/tools.json`, [git.md](git.md) "How git gets there"). They run on the host (WebPod's host mode), not in the emulated guest. Each package is downloaded the first time one of its commands runs.

| Commands | Package | What it is |
|---|---|---|
| `python`, `python3`, `pip` | `@webpodjs/tool-pyodide` 314.0.8-wp.4 (6.9 MB) | Pyodide's CPython 3.14, run as a node program. It has `python -m venv` and `pip`, which installs pure-Python wheels and Pyodide's builds of binary packages (numpy, pydantic-core, ...). Servers work: uvicorn, `flask run`, Django's `runserver`. No threads. |
| `python3.15`, `cpython`, `pip3.15` | `@webpodjs/tool-cpython` 3.15.2-wp.6 (18.1 MB) | CPython 3.15's WASI build, with threads, subprocesses, sockets and `ssl`, and CPython's own pip as `pip3.15` (`python3.15 -m pip`): it installs pure-Python packages from PyPI into `~/.local/lib/python3.15/site-packages`, or a venv's (`python3.15 -m venv`). |
| `ruff` | `@webpodjs/tool-ruff` 0.17.6-wp.1 (22 MB) | Ruff's WASI build: linter, formatter and language server (`ruff server`). |
| `ty` | `@webpodjs/tool-ty` 1.3.0-wp.1 (31 MB) | ty's WASI build: type checker and language server (`ty server`). |

WebPod's `docs/tools.md` (in webpodjs/webpod, "cpython" and "pyodide") lists what each one can and cannot do.

The guest can have a Python of its own too: `apk add python3 py3-pip`. Alpine's package server (`dl-cdn.alpinelinux.org`) sends no CORS headers, so the pod's network reaches it through the app's CORS proxy (`/_proxy`, `deploy/app/src/proxy/alpine.js`), GET only and cached. That Python is emulated, though: about 100 to 180 times as slow as native code (below), and its `pip` fails at the end of each download (`Connection broken: OSError(22, 'Invalid argument')`): its HTTP cache maps the downloaded file in a way the pod's shared folders refused. `pip install --no-cache-dir` gets around it, and WebPod 0.6.0's guest kernel fixes it. What `apk` installs is gone the next time the pod opens, unless the setting `webcode.pod.keepSystemChanges` is on ([architecture.md](architecture.md), "Reopening a pod").

## Speed

These numbers come from Chromium on Linux (4 vCPU Xeon, 2.1 GHz), using the same pod and files for each Python. Native means the machine's own CPython 3.11. Each script is a loop of 2 million iterations, `json` dumps and loads of 100,000 records, and a regular expression over 1.2 MB. pytest runs 20 small tests.

| | `-c pass` | loop / json / re | `venv` | `pip install pytest` | pytest |
|---|---|---|---|---|---|
| native (reference) | 0.02 s | 0.16 / 0.53 / 0.04 s | | | |
| `python` (Pyodide 3.14) | 2.7–3.8 s | 0.37 / 0.43 / 0.04 s | 11 s | 11 s | 4.0 s |
| `python3.15` (WASI) | 1.2–1.4 s | 0.62 / 0.54 / 0.04 s | – | 10–17 s (Pyodide's pip, `--target`) | 3.4–4.7 s |
| the guest's CPython 3.14 (apk's, emulated) | 1.9–5 s | 28.5 / 28.7 / 4.6 s | 635 s | fails (`Connection broken`) without `--no-cache-dir` | |

A run is mostly start-up: pytest's 20 tests take 0.1 s of their 4 s. With Pyodide, `pip install requests` takes 5 s and `requests` gets an https URL; `pip install numpy` takes 8 s and a 500×500 matrix product 0.6 s.

## Editor features

- **basedpyright** (`detachhead.basedpyright`) gives the language features. It is pyright's language server in JavaScript and runs in the Node extension host.
  - WebCode sets `basedpyright.importStrategy` to `useBundled`. Its default, `fromEnvironment`, asks ms-python.python for the interpreter, and activation fails without it.
  - Diagnostics, completion, hover and inlay hints work. The first diagnostics arrive about 16 s after the first `.py` file is opened in a load, because the Node extension host starts then. Completions take about a second.
  - `ms-pyright.pyright`, pyright's own extension, was not tried.
- **Ruff** (`charliermarsh.ruff`) lints and formats. WebCode sets `ruff.path` to the pod's `ruff` (`/root/.webpod/bin/ruff`), so the extension runs WebPod's build on the host; the native ruff it bundles would run in the guest. Diagnostics, formatting (set `"[python]": { "editor.defaultFormatter": "charliermarsh.ruff" }`), quick fixes and Fix All work.
- **ty** (`astral-sh.ty`) type-checks, and its language server answers hovers (tried; its other features were not). WebCode sets `ty.path` to the pod's `ty` (`/root/.webpod/bin/ty`), likewise.
  - Both extensions start with the Node extension host, when a `.py` file opens or the folder has one. Their first diagnostics came about 22 s after the first `.py` file opened on a first run (the Node extension host's start, and the two packages' first download), 8 to 9 s on later loads.
- **ms-python.python** installs the alpine-x64 build, with debugpy and Python Environments from its extension pack (Pylance is not on Open VSX). It finds both of the pod's Pythons. WebCode sets `python.defaultInterpreterPath` to `python3.15`. Pyodide's `python` is an interpreter it takes too: its `sys.executable` is the command's launcher (`~/.webpod/bin/python`; before 314.0.8-wp.3 a `.mjs` file, which the extension reported as invalid).
  - Works: selecting the interpreter, and Run Python File, which runs `python3.15` in a terminal.
  - Testing does not work yet: test discovery fails because the extension reads the results from a FIFO, which host processes cannot open (`ERR_INVALID_FD_TYPE`). Run pytest in a terminal instead.
  - Debugging (ms-python.debugpy) does not work yet. With `python3.15` the adapter answers `initialize`, but the launcher it starts ends at once: it imports `ctypes`, which CPython's WASI build has not got (no libffi), and its error goes to `/dev/null`, so the session never starts. The end of a session would wait too: in host mode, a thread waiting in a socket's `recv` is not woken when another thread shuts the socket down. `@webpodjs/tool-cpython` 3.15.2-wp.6, which WebCode registers, fixes the first (a `ctypes` without a foreign function interface, `preexec_fn` not run, `os.killpg`), and WebPod 0.6.0's host mode the second: with both, breakpoints, stepping, the program's end and Stop work. Pyodide's `python` has no threads, which debugpy needs.
  - Without Pylance its language server is Jedi, on `python3.15`. Use basedpyright instead, and set `python.languageServer` to `None`.

## Working with it

For the editor, take Ruff, and one of ty or basedpyright for types and language features, not both (each reports the
same errors and answers hovers and completions):

- **ty**: it runs as a process of its own (WebAssembly on the host), not in the Node extension host, where basedpyright
  and the other Node extensions share one process. Take it unless you need pyright's checks.
- **basedpyright**: pyright's checks and configuration (`pyrightconfig.json`, `[tool.pyright]`), for a project that
  already relies on them. Disable ty (or do not install it).

Use the terminal's `python` and `pip` (Pyodide's) to install packages and run programs, tests and servers:

```sh
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -m pytest
python -m http.server 8000      # or uvicorn, flask run: the port is forwarded as any other
```

Limits:

- Binary packages install only from Pyodide's own builds. Wheels for other platforms and sdists with C code do not install.
- Pyodide has no threads. Neither Python has `fork` or `multiprocessing`.
- The two Pythons have separate site-packages. What `pip` installs goes into Pyodide's site-packages, for `python`; what `pip3.15` installs is `python3.15`'s, which the Python extension runs. For a project the extension works on, install with `pip3.15` (or in a venv of `python3.15`): pure-Python packages only, as CPython's WASI build has no wheels with C code.
