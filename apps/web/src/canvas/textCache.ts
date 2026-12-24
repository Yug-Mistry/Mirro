/**
 * Caches wrapped text lines keyed by (objectId, text, widthBucket, fontSize)
 * so panning at 2,000 objects never recomputes ctx.measureText every frame.
 */
interface CacheEntry {
  key: string;
  lines: string[];
}

export class TextWrapCache {
  private readonly cache = new Map<string, CacheEntry>();

  public getWrappedLines(
    ctx: CanvasRenderingContext2D,
    objectId: string,
    text: string,
    maxWidth: number,
    fontSize: number,
  ): string[] {
    const widthKey = Math.max(20, Math.round(maxWidth));
    const key = `${fontSize}|${widthKey}|${text}`;
    const cached = this.cache.get(objectId);
    if (cached && cached.key === key) {
      return cached.lines;
    }

    const lines: string[] = [];
    const paragraphs = text.split('\n');
    for (const para of paragraphs) {
      if (!para) {
        lines.push('');
        continue;
      }
      const words = para.split(/\s+/);
      let current = '';
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (ctx.measureText(candidate).width <= widthKey || !current) {
          current = candidate;
        } else {
          lines.push(current);
          current = word;
        }
      }
      if (current) lines.push(current);
    }

    this.cache.set(objectId, { key, lines });
    return lines;
  }

  public invalidate(objectId: string): void {
    this.cache.delete(objectId);
  }

  public clear(): void {
    this.cache.clear();
  }
}
