export const dateFromName = (name) => name.match(/(?:^|\D)(20\d{6}(?:\d{6})?)(?:\D|$)/)?.[1] ?? null;

export function formatDate(d) {
  if (!d) return null;
  const n = (a, b) => Number(d.slice(a, b));
  const at = new Date(n(0, 4), n(4, 6) - 1, n(6, 8), n(8, 10), n(10, 12));
  const day = at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return d.length < 12 ? day : `${day}, ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}
