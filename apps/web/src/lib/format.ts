import type { RoomMode } from '../types/api';

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function modeLabel(mode: RoomMode | string | null | undefined): string {
  if (mode === 'ONE_ON_ONE') return '1-on-1';
  if (mode === 'GD') return 'Group Discussion';
  if (mode === 'CUSTOM') return 'Custom';
  return 'Session';
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatCountdown(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function eloTier(elo: number): { name: string; color: string } {
  if (elo >= 1600) return { name: 'Master', color: 'text-amber-300' };
  if (elo >= 1450) return { name: 'Diamond', color: 'text-cyan-300' };
  if (elo >= 1320) return { name: 'Platinum', color: 'text-emerald-300' };
  if (elo >= 1200) return { name: 'Gold', color: 'text-yellow-200' };
  if (elo >= 1100) return { name: 'Silver', color: 'text-zinc-300' };
  return { name: 'Challenger', color: 'text-orange-300' };
}
