export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly startedAt = Date.now();

  inc(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot(): Record<string, number> {
    return {
      uptime_seconds: Math.floor((Date.now() - this.startedAt) / 1000),
      ...Object.fromEntries(this.counters),
    };
  }
}
