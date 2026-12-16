import { Transform } from 'node:stream';
import { tooLarge } from './errors';

export class ByteLimitTransform extends Transform {
  private bytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly label = 'File',
  ) {
    super();
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void {
    this.bytes += chunk.length;
    if (this.bytes > this.maxBytes) {
      callback(tooLarge(`${this.label} must be ${Math.floor(this.maxBytes / 1024 / 1024)} MB or smaller.`));
      return;
    }
    callback(null, chunk);
  }
}
