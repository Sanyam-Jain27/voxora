from __future__ import annotations

from app.services.elo import EloPlayer, compute_elo


def test_single_player_unchanged():
    out = compute_elo([EloPlayer("u1", 1200, 80)])
    assert len(out) == 1
    assert out[0].delta == 0
    assert out[0].after == 1200


def test_1v1_equal_rating_higher_score_wins():
    out = compute_elo([EloPlayer("a", 1200, 85), EloPlayer("b", 1200, 55)], k=24, score_scale=20)
    by_id = {c.user_id: c for c in out}
    assert by_id["a"].delta > 0
    assert by_id["b"].delta < 0
    assert by_id["a"].delta == -by_id["b"].delta


def test_1v1_tie_same_rating_no_change():
    out = compute_elo([EloPlayer("a", 1200, 70), EloPlayer("b", 1200, 70)])
    assert all(c.delta == 0 for c in out)


def test_gd_four_players_zero_sum():
    players = [
        EloPlayer("a", 1200, 90),
        EloPlayer("b", 1200, 75),
        EloPlayer("c", 1200, 60),
        EloPlayer("d", 1200, 45),
    ]
    out = compute_elo(players)
    assert out[0].delta > out[1].delta > out[2].delta > out[3].delta
    assert abs(sum(c.delta for c in out)) <= 2


def test_elo_respects_floor():
    out = compute_elo([EloPlayer("low", 105, 10), EloPlayer("high", 1500, 95)], floor=100)
    by_id = {c.user_id: c for c in out}
    assert by_id["low"].after >= 100
