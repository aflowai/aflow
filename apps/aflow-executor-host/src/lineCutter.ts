/**
 * Bytes cut into lines, each held to at most `maxLineBytes` while it is read:
 * the rest of a longer line is counted and dropped, never buffered. Each line
 * is handed over with its whole length in bytes, so a line longer than what
 * was handed over says so.
 */
export class LineCutter {
  private parts: Buffer[] = [];
  private held = 0;
  private bytes = 0;
  private pending = false;

  constructor(
    private readonly maxLineBytes: number,
    private readonly onLine: (line: string, bytes: number) => void,
  ) {}

  push(chunk: Buffer): void {
    let start = 0;
    while (start <= chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline;
      this.hold(chunk.subarray(start, end));
      if (newline === -1) return;
      this.emit();
      start = newline + 1;
    }
  }

  /** Hand over a last line that no newline ended. */
  end(): void {
    if (this.pending) this.emit();
  }

  private hold(segment: Buffer): void {
    if (segment.length === 0) return;
    this.pending = true;
    this.bytes += segment.length;
    const room = this.maxLineBytes - this.held;
    if (segment.length > room) {
      if (room > 0) this.parts.push(segment.subarray(0, room));
      this.held = this.maxLineBytes;
      return;
    }
    this.parts.push(segment);
    this.held += segment.length;
  }

  private emit(): void {
    let line = Buffer.concat(this.parts).toString('utf8');
    let bytes = this.bytes;
    if (bytes <= this.maxLineBytes && line.endsWith('\r')) {
      line = line.slice(0, -1);
      bytes -= 1;
    }
    this.parts = [];
    this.held = 0;
    this.bytes = 0;
    this.pending = false;
    this.onLine(line, bytes);
  }
}
