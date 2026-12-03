"""Anumaan — missing-sensor intelligence that knows what it saw vs. what it inferred.

SNH'26 · AI Track · SNH-AI-04 (SenseFusion).
"""

import warnings as _warnings

# numpy 2.0 + Apple Accelerate emits spurious FP warnings from matmul; results are finite.
_warnings.filterwarnings("ignore", message=".*encountered in matmul")

__version__ = "1.0.0"
