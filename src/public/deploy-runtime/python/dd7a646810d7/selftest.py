"""Checks that this copy of the model answers the way DLWAY did.

The bundle carries test cases: sample inputs with the answers DLWAY got for them. This loads the model, runs them, and says whether every number is
within the bundle's tolerance. The generated apps run it when they start and show the failure in place of the form, so an app that has been
broken (a changed library, a damaged file) says so instead of giving wrong answers.

    python selftest.py          prints the result, exits 1 when a case fails
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any, Optional, Tuple

import dlway_runtime as runtime


def ready(path: Optional[str] = None) -> Tuple[Optional[Any], dict]:
    """Loads the bundle in `path` (this folder by default) and runs its test cases: the model, or None if it could not load, and the report.

    A failing case does not raise: the report lists it, so an app can show it.
    """
    root = Path(path) if path else Path(__file__).resolve().parent
    try:
        model = runtime.load(str(root))
    except Exception as error:  # noqa: BLE001 - a model that cannot load is a failed self-test, with the reason
        report = {"total": 0, "passed": 0, "skipped": False, "failures": [{"label": "loading the model", "worstDifference": float("inf"), "message": f"{type(error).__name__}: {error}"}]}
        return None, report
    return model, model.run_tests()


def check(path: Optional[str] = None) -> dict:
    """The self-test's report for the bundle in `path`."""
    return ready(path)[1]


def explain(report: dict) -> str:
    """The report in a few lines of words."""
    if report.get("skipped"):
        return "This bundle has no test cases, so its answers were not checked."
    if not report["failures"]:
        return f"All {report['total']} test cases give the answers DLWAY got."
    lines = [f"{len(report['failures'])} of {report['total']} test cases do not give the answers DLWAY got:"]
    for failure in report["failures"][:5]:
        detail = failure.get("message") or f"off by {failure['worstDifference']:.6g}"
        lines.append(f"  - {failure['label']}: {detail}")
    return "\n".join(lines)


def main() -> int:
    report = check()
    print(explain(report))
    return 1 if report["failures"] else 0


if __name__ == "__main__":
    sys.exit(main())
