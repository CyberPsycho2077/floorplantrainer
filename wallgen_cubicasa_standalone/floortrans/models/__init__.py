"""Model definitions used by CubiCasa5K.

Vendored minimal subset to support inference only.
"""

from __future__ import annotations

from .hg_furukawa_original import hg_furukawa_original


def get_model(name: str, n_classes: int | None = None, version=None):
    if name != "hg_furukawa_original":
        raise ValueError(f"Model {name} not available")

    if n_classes is None:
        raise ValueError("n_classes is required")

    # NOTE: The original CubiCasa code initializes from a pose-pretrain weight file
    # via `init_weights()`. For this standalone runner we skip that step because we
    # load the full segmentation checkpoint right after construction.
    return hg_furukawa_original(n_classes=n_classes)
