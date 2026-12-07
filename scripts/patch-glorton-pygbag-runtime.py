#!/usr/bin/env python3
"""Patch PyGBag browser runtime to use the same-origin Glorton package repository."""
from __future__ import annotations

import argparse
from pathlib import Path


OLD_PYTHONRC = '''    if (__WASM__ and __EMSCRIPTEN__) or platform.is_browser:
        port = "443"

        # pygbag mode
        if platform.window.location.href.find("//localhost:") > 0:
            port = str(platform.window.location.port)

            # pygbag developer mode ( --dev )
            if ("-i" in PyConfig.orig_argv) or (port == "8666"):
                PyConfig.dev_mode = 1
                print(sys._emscripten_info)

            PyConfig.pygbag = 1
        else:
            PyConfig.pygbag = 0

        if (PyConfig.dev_mode > 0) or PyConfig.pygbag:
            # in pygbag dev mode use local repo
            PyConfig.pkg_indexes = []
            for idx in PYCONFIG_PKG_INDEXES_DEV:
                redirect = idx.replace("<port>", port)
                PyConfig.pkg_indexes.append(redirect)

            print("807: DEV MODE ON", PyConfig.pkg_indexes)
'''
NEW_PYTHONRC = '''    if (__WASM__ and __EMSCRIPTEN__) or platform.is_browser:
        location = platform.window.location
        port = str(location.port or ("443" if location.protocol == "https:" else "80"))
        local_provider_repo = None

        # The deployed Glorton shell owns this runtime and its package mirror.
        if str(location.pathname).startswith("/glorton-local/"):
            local_provider_repo = str(location.origin) + "/glorton-local/pygbag-runtime/archives/repo/"
            os.environ["PYGPI"] = local_provider_repo

        # pygbag mode
        if location.href.find("//localhost:") > 0:
            port = str(location.port)

            # pygbag developer mode ( --dev )
            if ("-i" in PyConfig.orig_argv) or (port == "8666"):
                PyConfig.dev_mode = 1
                print(sys._emscripten_info)

            PyConfig.pygbag = 1
        else:
            PyConfig.pygbag = 0

        if local_provider_repo:
            PyConfig.pkg_indexes = [local_provider_repo]
            print("807: LOCAL GLO RUNTIME REPO", PyConfig.pkg_indexes)
        elif (PyConfig.dev_mode > 0) or PyConfig.pygbag:
            PyConfig.pkg_indexes = []
            for idx in PYCONFIG_PKG_INDEXES_DEV:
                redirect = idx.replace("<port>", port)
                PyConfig.pkg_indexes.append(redirect)

            print("807: DEV MODE ON", PyConfig.pkg_indexes)
'''
OLD_PRELOAD = '''        from aio.pep0723 import Config

        if not aio.cross.simulator:
'''
NEW_PRELOAD = '''        from aio.pep0723 import Config

        if not aio.cross.simulator:
            # Set the package index before async_repos() caches repository metadata.
            try:
                location = platform.window.location
                if str(location.pathname).startswith("/glorton-local/"):
                    local_provider_repo = str(location.origin) + "/glorton-local/pygbag-runtime/archives/repo/"
                    os.environ["PYGPI"] = local_provider_repo
                    Config.PKG_INDEXES = [local_provider_repo]
                    print("LOCAL GLO PACKAGE INDEX", Config.PKG_INDEXES)
            except Exception as error:
                print("LOCAL GLO PACKAGE INDEX SETUP FAILED", repr(error))

'''

OLD_CPYTHON_PRELOAD = '''        import aio
        import aio.pep0723
        from aio.pep0723 import Config

        if not aio.cross.simulator:
            # env path is set by pep0723
'''
NEW_CPYTHON_PRELOAD = '''        import aio
        import aio.pep0723
        from aio.pep0723 import Config

        if not aio.cross.simulator:
            # Set the package index before async_repos() caches repository metadata.
            try:
                location = platform.window.location
                if str(location.pathname).startswith("/glorton-local/"):
                    local_provider_repo = str(location.origin) + "/glorton-local/pygbag-runtime/archives/repo/"
                    os.environ["PYGPI"] = local_provider_repo
                    Config.PKG_INDEXES = [local_provider_repo]
                    print("LOCAL GLO PACKAGE INDEX", Config.PKG_INDEXES)
            except Exception as error:
                print("LOCAL GLO PACKAGE INDEX SETUP FAILED", repr(error))

            # env path is set by pep0723
'''

OLD_CPYTHONRC = '''        if (__WASM__ and __EMSCRIPTEN__) or platform.is_browser:
            if platform.window.location.href.find("//localhost:") > 0:
'''
NEW_CPYTHONRC = '''        if (__WASM__ and __EMSCRIPTEN__) or platform.is_browser:
            if str(platform.window.location.pathname).startswith("/glorton-local/"):
                local_provider_repo = str(platform.window.location.origin) + "/glorton-local/pygbag-runtime/archives/repo/"
                os.environ["PYGPI"] = local_provider_repo
                from aio.pep0723 import Config
                Config.PKG_INDEXES = [local_provider_repo]
                print("807: LOCAL GLO RUNTIME REPO", Config.PKG_INDEXES)

            if platform.window.location.href.find("//localhost:") > 0:
'''

OLD_MOBILE = '''window.mobile = () => {
    try {
        return navigator.userAgentData.mobile
    } catch (x) {
        console.warn("FIXME:", x)
    }

    return mobile_check()
}'''
NEW_MOBILE = '''window.mobile = () => {
    const mobile = navigator.userAgentData?.mobile;
    return typeof mobile === "boolean" ? mobile : mobile_check();
}'''


def replace_once(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    old_count, new_count = text.count(old), text.count(new)
    if old_count == 0 and new_count == 1:
        return
    if old_count != 1 or new_count != 0:
        raise SystemExit(f"Expected one unpatched target in {path}, found old={old_count}, new={new_count}")
    path.write_text(text.replace(old, new, 1), encoding="utf-8", newline="\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help="pygbag-runtime directory")
    args = parser.parse_args()
    runtime = args.runtime.resolve()
    archive = runtime / "archives/0.9"
    pythonrc = archive / "pythonrc.py"
    cpythonrc = archive / "cpythonrc.py"
    pythons = archive / "pythons.js"
    if not all(path.is_file() for path in (pythonrc, cpythonrc, pythons)):
        raise SystemExit("Expected PyGBag 0.9 pythonrc.py, cpythonrc.py, and pythons.js")
    replace_once(cpythonrc, OLD_CPYTHON_PRELOAD, NEW_CPYTHON_PRELOAD)
    replace_once(pythonrc, OLD_PYTHONRC, NEW_PYTHONRC)
    replace_once(pythons, OLD_MOBILE, NEW_MOBILE)
    print(f"Patched cpythonrc package index, runtime fallback, and mobile detection in {runtime}")


if __name__ == "__main__":
    main()
