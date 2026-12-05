"""Trained model bundle: per-modality situation classifiers, cross-modal
reconstruction ensembles, temporal dynamics and calibration constants."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

from .config import FEATURES, MODALITIES, N_FEAT, S
from .nn import FastMLP

ARTIFACT_DIR = Path(__file__).resolve().parent.parent / "artifacts"

# Reconstruction memory buckets: how long since the target sensor was last observed.
LAG_EDGES_S = [10.0, 60.0, 300.0]
N_LAG_BINS = len(LAG_EDGES_S) + 2  # 0 = no memory, then <=10s, <=60s, <=300s, >300s
MEM_NORM_S = 300.0


def lag_bin(age_s: Optional[float]) -> int:
    if age_s is None:
        return 0
    for i, edge in enumerate(LAG_EDGES_S):
        if age_s <= edge:
            return i + 1
    return N_LAG_BINS - 1


def others(target: str) -> List[str]:
    return [m for m in MODALITIES if m != target]


def recon_input_dim(target: str) -> int:
    return sum(N_FEAT[o] + 1 for o in others(target)) + S + N_FEAT[target] + 2


def build_recon_inputs(target: str, other_feats: Dict[str, np.ndarray], other_mask: Dict[str, np.ndarray],
                       posterior: np.ndarray, mem: np.ndarray, mem_mask: np.ndarray,
                       age_s: np.ndarray) -> np.ndarray:
    """Vectorized reconstruction input builder (rows = samples).

    other_feats[o]: (N, n_o); other_mask[o]: (N,) 0/1; posterior: (N, S);
    mem: (N, n_target); mem_mask: (N,); age_s: (N,)
    """
    cols = []
    for o in others(target):
        msk = other_mask[o].reshape(-1, 1).astype(np.float64)
        cols.append(other_feats[o] * msk)
        cols.append(msk)
    cols.append(posterior)
    mm = mem_mask.reshape(-1, 1).astype(np.float64)
    cols.append(mem * mm)
    cols.append(mm)
    age = np.where(mem_mask > 0, np.minimum(age_s / MEM_NORM_S, 1.0), 1.0).reshape(-1, 1)
    cols.append(age)
    return np.concatenate(cols, axis=1)


class ModelBundle:
    def __init__(self):
        self.clf: Dict[str, FastMLP] = {}
        self.recon: Dict[str, List[FastMLP]] = {}
        self.baseline: Optional[FastMLP] = None
        self.baseline_dropout: Optional[FastMLP] = None
        self.A = np.eye(S)
        self.pi = np.full(S, 1.0 / S)
        self.meta: Dict = {}

    # ------------------------------------------------------------- inference
    def classify(self, modality: str, x: np.ndarray) -> np.ndarray:
        p = self.clf[modality](x)
        return np.clip(p, 1e-4, 1.0)

    def reconstruct(self, target: str, avail: Dict[str, np.ndarray], posterior: np.ndarray,
                    mem: Optional[np.ndarray], age_s: Optional[float],
                    online_scale: float = 1.0) -> Tuple[np.ndarray, np.ndarray]:
        """Predict the target modality's features from the trusted others.

        Returns (mean, sigma) per feature. sigma combines ensemble disagreement
        (epistemic) with a calibrated, outage-length-dependent residual (aleatoric).
        """
        feats, masks = {}, {}
        for o in others(target):
            v = avail.get(o)
            feats[o] = (np.zeros(N_FEAT[o]) if v is None else v).reshape(1, -1)
            masks[o] = np.array([0.0 if v is None else 1.0])
        has_mem = mem is not None
        x = build_recon_inputs(
            target, feats, masks, posterior.reshape(1, -1),
            (mem if has_mem else np.zeros(N_FEAT[target])).reshape(1, -1),
            np.array([1.0 if has_mem else 0.0]), np.array([age_s if has_mem else 0.0]))
        preds = np.stack([net(x)[0] for net in self.recon[target]])
        mean = np.clip(preds.mean(axis=0), 0.0, 1.0)
        ens = preds.std(axis=0)
        n_avail = int(sum(masks[o][0] for o in masks))
        alea = np.asarray(self.meta["alea_sigma"][target])[lag_bin(age_s if has_mem else None), n_avail]
        sigma = np.sqrt(ens ** 2 + alea ** 2) * self.meta["recon_scale"][target] * online_scale
        return mean, np.maximum(sigma, 1e-3)

    # ------------------------------------------------------------ persistence
    def save(self, path: Path = ARTIFACT_DIR):
        path.mkdir(parents=True, exist_ok=True)
        arrays: Dict[str, np.ndarray] = {"A": self.A, "pi": self.pi}
        for m, net in self.clf.items():
            arrays.update(net.to_arrays(f"clf/{m}"))
        for m, nets in self.recon.items():
            for k, net in enumerate(nets):
                arrays.update(net.to_arrays(f"recon/{m}/{k}"))
        if self.baseline is not None:
            arrays.update(self.baseline.to_arrays("baseline"))
        if self.baseline_dropout is not None:
            arrays.update(self.baseline_dropout.to_arrays("baseline_dropout"))
        np.savez_compressed(path / "models.npz", **arrays)
        meta = dict(self.meta)
        meta["n_recon"] = {m: len(n) for m, n in self.recon.items()}
        (path / "meta.json").write_text(json.dumps(meta, indent=2))

    @classmethod
    def load(cls, path: Path = ARTIFACT_DIR) -> "ModelBundle":
        b = cls()
        store = dict(np.load(path / "models.npz"))
        b.meta = json.loads((path / "meta.json").read_text())
        b.A, b.pi = store["A"], store["pi"]
        for m in MODALITIES:
            b.clf[m] = FastMLP.from_arrays(store, f"clf/{m}")
            b.recon[m] = [FastMLP.from_arrays(store, f"recon/{m}/{k}") for k in range(b.meta["n_recon"][m])]
        if "baseline/n" in store:
            b.baseline = FastMLP.from_arrays(store, "baseline")
        if "baseline_dropout/n" in store:
            b.baseline_dropout = FastMLP.from_arrays(store, "baseline_dropout")
        return b


def model_sha(path: Path = ARTIFACT_DIR) -> str:
    """Short fingerprint of the trained weights; result files record it so a stale table can be detected."""
    import hashlib
    return hashlib.sha1((path / "models.npz").read_bytes()).hexdigest()[:12]


def features_of(modality: str) -> List[str]:
    return FEATURES[modality]
