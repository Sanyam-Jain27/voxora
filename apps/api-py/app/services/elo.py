from __future__ import annotations

from dataclasses import dataclass

from app.core.config import get_settings


@dataclass(frozen=True)
class EloPlayer:
    user_id: str
    rating: int
    score: float


@dataclass(frozen=True)
class EloChange:
    user_id: str
    before: int
    delta: int
    after: int


def compute_elo(
    players: list[EloPlayer],
    *,
    k: int | None = None,
    score_scale: int | None = None,
    floor: int | None = None,
) -> list[EloChange]:
    """Deterministic pairwise ELO calculation (never delegated to the AI).

    - Overall score = 50% communication + 50% domain.
    - Expected win probability: 1 / (1 + 10^((r_b - r_a) / 400)).
    - Actual win fraction: 1 / (1 + 10^(-(score_a - score_b) / score_scale)).
    - Multi-player (GD): every pair is compared with weight 1 / (n - 1).
    """
    settings = get_settings()
    k_val = settings.elo_k if k is None else k
    scale_val = settings.elo_score_scale if score_scale is None else score_scale
    floor_val = settings.elo_floor if floor is None else floor

    n = len(players)
    if n < 2:
        return [EloChange(user_id=p.user_id, before=p.rating, delta=0, after=p.rating) for p in players]

    weight = 1.0 / (n - 1)
    changes: list[EloChange] = []
    for a in players:
        total = 0.0
        for b in players:
            if b.user_id == a.user_id:
                continue
            expected = 1.0 / (1.0 + 10.0 ** ((b.rating - a.rating) / 400.0))
            actual = 1.0 / (1.0 + 10.0 ** (-(a.score - b.score) / scale_val))
            total += weight * k_val * (actual - expected)
        rounded = int(round(total))
        after = max(floor_val, a.rating + rounded)
        changes.append(
            EloChange(
                user_id=a.user_id,
                before=a.rating,
                delta=after - a.rating,
                after=after,
            )
        )
    return changes
