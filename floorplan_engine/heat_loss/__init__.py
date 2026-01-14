"""Heat-loss calculation helpers for floorplantrainer.

Design goals:
- Deterministic, auditable calculations.
- Human-authored geometry is authoritative.
- Conservative handling of ambiguity (flag UNCERTAIN; do not auto-fix).

This package is intentionally small and JSON-first so it can be driven from the
Electron authoring UI later.
"""

from .io import load_project
from .calc import compute_heat_loss

__all__ = ["load_project", "compute_heat_loss"]
