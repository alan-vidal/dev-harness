export function lineAtOffset(content: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}
