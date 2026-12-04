/**
 * Demultiplexes Docker's 8-byte multiplexed stream frames (stdout/stderr) when tty=false.
 * Frame header: [streamType(1), 0, 0, 0, payloadLengthBE(4)].
 */
export class DockerStreamDemuxer {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): string[] {
    if (chunk.length === 0) return [];
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const out: string[] = [];

    while (this.buffer.length >= 8) {
      const streamType = this.buffer[0];
      const looksLikeHeader =
        (streamType === 1 || streamType === 2 || streamType === 0) &&
        this.buffer[1] === 0 &&
        this.buffer[2] === 0 &&
        this.buffer[3] === 0;

      if (!looksLikeHeader) {
        // Plain TTY stream without multiplexing headers
        out.push(this.buffer.toString('utf8'));
        this.buffer = Buffer.alloc(0);
        break;
      }

      const payloadLength = this.buffer.readUInt32BE(4);
      if (this.buffer.length < 8 + payloadLength) {
        break;
      }

      const payload = this.buffer.subarray(8, 8 + payloadLength).toString('utf8');
      if (payload.length > 0) out.push(payload);
      this.buffer = this.buffer.subarray(8 + payloadLength);
    }

    return out;
  }

  flush(): string {
    if (this.buffer.length === 0) return '';
    const text = this.buffer.toString('utf8');
    this.buffer = Buffer.alloc(0);
    return text;
  }
}
