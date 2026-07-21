// Shared shot-tracking domain helpers. Every screen that reasons about zones,
// per-zone accuracy, or session dates pulls from here so the zone list, the
// make/miss result strings, and the color tiers live in exactly one place.
import { colors } from './theme';

// Court zones — a shot is stamped with the selected zone at capture time and the
// Shot Chart / summaries build their per-zone breakdowns from this order.
export const ZONES = ['Left', 'Paint', 'Right', 'Mid', 'FT', '3PT'];

// Standard accuracy tiering (make / accent / miss) shared by every percentage
// display. `pct` is null when there's no data for the bucket.
export function scoreColor(pct) {
  if (pct === null || pct === undefined) return colors.textMuted;
  if (pct >= 50) return colors.make;
  if (pct >= 35) return colors.accent;
  return colors.miss;
}

// Per-zone make/total/pct for a flat list of shots ({ result, zone, ... }).
export function getZoneStats(shots) {
  const stats = {};
  for (const zone of ZONES) {
    const zoned = shots.filter(s => s.zone === zone);
    const makes = zoned.filter(s => s.result === 'Make').length;
    const total = zoned.length;
    stats[zone] = { makes, total, pct: total > 0 ? Math.round((makes / total) * 100) : null };
  }
  return stats;
}

// A session id is the epoch-ms start time as a string; render it relative to now.
export function formatSessionDate(idStr) {
  const d = new Date(parseInt(idStr));
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const sessionDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  if (sessionDay === todayStart) return `Today, ${timeStr}`;
  if (sessionDay === todayStart - 86400000) return `Yesterday, ${timeStr}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${timeStr}`;
}
