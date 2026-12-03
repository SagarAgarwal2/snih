"""Tiny numpy-only MLP runtime.

Models are trained with scikit-learn, then exported to plain weight arrays so the
runtime needs nothing but numpy (fast single-sample inference, small, edge friendly,
no pickle files).
"""
from __future__ import annotations

from typing import Dict, List

import numpy as np


class FastMLP:
    def __init__(self, mean: np.ndarray, scale: np.ndarray, weights: List[np.ndarray],
                 biases: List[np.ndarray], out: str):
        self.mean = mean
        self.scale = scale
        self.weights = weights
        self.biases = biases
        self.out = out  # "softmax" | "identity"

    @classmethod
    def from_sklearn(cls, scaler, mlp) -> "FastMLP":
        out = "identity" if mlp.out_activation_ == "identity" else "softmax"
        W = [w.astype(np.float64) for w in mlp.coefs_]
        b = [x.astype(np.float64) for x in mlp.intercepts_]
        if mlp.out_activation_ == "logistic":  # binary case: expand to 2 logits
            W[-1] = np.concatenate([np.zeros_like(W[-1]), W[-1]], axis=1)
            b[-1] = np.concatenate([np.zeros_like(b[-1]), b[-1]])
        return cls(scaler.mean_.astype(np.float64), scaler.scale_.astype(np.float64), W, b, out)

    def __call__(self, x: np.ndarray) -> np.ndarray:
        single = x.ndim == 1
        h = (np.atleast_2d(x) - self.mean) / self.scale
        for i, (w, b) in enumerate(zip(self.weights, self.biases)):
            h = h @ w + b
            if i < len(self.weights) - 1:
                np.maximum(h, 0.0, out=h)
        if self.out == "softmax":
            h = h - h.max(axis=1, keepdims=True)
            np.exp(h, out=h)
            h /= h.sum(axis=1, keepdims=True)
        return h[0] if single else h

    def to_arrays(self, prefix: str) -> Dict[str, np.ndarray]:
        d = {f"{prefix}/mean": self.mean, f"{prefix}/scale": self.scale,
             f"{prefix}/n": np.array([len(self.weights)]),
             f"{prefix}/out": np.array([0 if self.out == "softmax" else 1])}
        for i, (w, b) in enumerate(zip(self.weights, self.biases)):
            d[f"{prefix}/W{i}"] = w
            d[f"{prefix}/b{i}"] = b
        return d

    @classmethod
    def from_arrays(cls, store, prefix: str) -> "FastMLP":
        n = int(store[f"{prefix}/n"][0])
        out = "softmax" if int(store[f"{prefix}/out"][0]) == 0 else "identity"
        W = [store[f"{prefix}/W{i}"] for i in range(n)]
        b = [store[f"{prefix}/b{i}"] for i in range(n)]
        return cls(store[f"{prefix}/mean"], store[f"{prefix}/scale"], W, b, out)
