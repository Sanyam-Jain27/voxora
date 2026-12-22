import { eloCfg } from '../../config/elo';

export interface EloPlayer {
  userId: string;
  rating: number;
  score: number;
}

export interface EloChange {
  userId: string;
  before: number;
  delta: number;
  after: number;
}

// Pure maths, no AI and no database. Every pair is compared, each pair weighted by 1 / (n - 1).
export function computeElo(players: EloPlayer[]): EloChange[] {
  const n = players.length;
  if (n < 2) {
    return players.map((p) => ({ userId: p.userId, before: p.rating, delta: 0, after: p.rating }));
  }
  const weight = 1 / (n - 1);

  return players.map((a) => {
    let sum = 0;
    for (const b of players) {
      if (b.userId === a.userId) continue;
      // What the ratings predict.
      const expected = 1 / (1 + Math.pow(10, (b.rating - a.rating) / 400));
      // What actually happened: a smooth win fraction that grows with the score lead.
      const actual = 1 / (1 + Math.pow(10, -(a.score - b.score) / eloCfg.scoreScale));
      sum += weight * eloCfg.k * (actual - expected);
    }
    const after = Math.max(eloCfg.floor, a.rating + (Math.round(sum) || 0));
    return { userId: a.userId, before: a.rating, delta: after - a.rating, after };
  });
}
