// Character helpers that count code points, so emoji are never split in half.

export function charLength(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

export function truncateChars(text: string, max: number): string {
  if (text.length <= max) return text; // UTF-16 length >= code points: cheap fast path
  return Array.from(text).slice(0, max).join("");
}
