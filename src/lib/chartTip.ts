/** Tooltip alignment for bar `idx` of `count`: edge bars anchor their tip inward so it is not clipped. */
export function tipAlign(idx: number, count: number): 'start' | 'center' | 'end' {
  if (count <= 2) return idx === 0 ? 'start' : 'end';
  if (idx < count * 0.25) return 'start';
  if (idx >= count * 0.75) return 'end';
  return 'center';
}
