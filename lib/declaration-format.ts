export type DeclarationRun = {text: string; bold: boolean; italic: boolean};

/** Small, text-only formatter. HTML and links are deliberately never interpreted. */
export function declarationRuns(value: string): DeclarationRun[] {
  const runs: DeclarationRun[] = [];
  const pattern = /(\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*)/g;
  let offset = 0;
  for (const match of value.matchAll(pattern)) {
    if (match.index! > offset) runs.push({text: value.slice(offset, match.index), bold: false, italic: false});
    runs.push({text: match[2] || match[3] || match[4], bold: Boolean(match[2] || match[3]), italic: Boolean(match[2] || match[4])});
    offset = match.index! + match[0].length;
  }
  if (offset < value.length) runs.push({text: value.slice(offset), bold: false, italic: false});
  return runs;
}

/** PDF wrapping measures every run with its actual font, including long words. */
export function wrapDeclaration(value: string, width: number, measure: (run: DeclarationRun) => number): DeclarationRun[][] {
  const lines: DeclarationRun[][] = [[]];
  let used = 0;
  for (const run of declarationRuns(value)) {
    for (const token of run.text.split(/(\n|[^\S\n]+|[^\s]+)/).filter(Boolean)) {
      if (token === '\n') {lines.push([]); used = 0; continue;}
      const part = {...run, text: token};
      const size = measure(part);
      if (used && used + size > width) {lines.push([]); used = 0;}
      if (!used && /^\s+$/.test(token)) continue;
      if (size <= width) {lines[lines.length - 1].push(part); used += size; continue;}
      for (const letter of token) {
        const glyph = {...part, text: letter};
        const glyphWidth = measure(glyph);
        if (used && used + glyphWidth > width) {lines.push([]); used = 0;}
        lines[lines.length - 1].push(glyph); used += glyphWidth;
      }
    }
  }
  return lines;
}
