/** Seitenbereich wie „1-3, 5, 8-“ in Seitenindizes (0-basiert) umwandeln; null = ungültig */
export function parseRange(text: string, count: number): number[] | null {
  const out: number[] = [];
  const parts = text.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const p of parts) {
    const m = p.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      const a = m[1] ? parseInt(m[1], 10) : 1;
      const b = m[2] ? parseInt(m[2], 10) : count;
      if (a < 1 || b > count || a > b) return null;
      for (let i = a; i <= b; i++) out.push(i - 1);
    } else if (/^\d+$/.test(p)) {
      const n = parseInt(p, 10);
      if (n < 1 || n > count) return null;
      out.push(n - 1);
    } else {
      return null;
    }
  }
  return out;
}
