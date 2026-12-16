export class DataLock {
  private reason: string | null = null;

  get locked(): boolean {
    return this.reason !== null;
  }

  get currentReason(): string | null {
    return this.reason;
  }

  tryAcquire(reason: string): boolean {
    if (this.reason) return false;
    this.reason = reason;
    return true;
  }

  release(): void {
    this.reason = null;
  }
}
