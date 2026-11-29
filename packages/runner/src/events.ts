import { RUNNER_EVENT_TYPES, RUNNER_LIMITS, type EventType, type RunnerEventBatch, type RunnerEventType } from "@crane/contracts";
import { FactoryRefused, type FactoryClient } from "./client.js";

type Outgoing = RunnerEventBatch["events"][number];

/** Events kept while the factory is unreachable. Older ones are dropped first, with a note saying so. */
const MAX_PENDING = 2000;

const isRunnerEvent = (type: EventType): type is RunnerEventType => (RUNNER_EVENT_TYPES as readonly string[]).includes(type);

/** JSON-safe event data, or nothing: the factory drops what it can't store anyway. */
function plainData(data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!data) return undefined;
  try {
    return JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Streams a job's events to the factory in batches, at most once per
 * `intervalMs`. Only the types the factory accepts are sent; the rest (status
 * changes and the like) belong to the factory. Events that can't be delivered
 * stay queued for the next flush, so a short outage loses nothing.
 */
export class EventStream {
  private pending: Outgoing[] = [];
  private dropped = 0;
  private timer: NodeJS.Timeout | null = null;
  private lastFlush = 0;
  private flushing: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly client: FactoryClient, private readonly jobId: string, private readonly intervalMs = 1000) {}

  emit = (type: EventType, message: string, data?: Record<string, unknown>): void => {
    if (this.closed || !isRunnerEvent(type)) return;
    const event: Outgoing = { type, message: message.slice(0, RUNNER_LIMITS.eventMessageChars) };
    const plain = plainData(data);
    if (plain) event.data = plain;
    this.pending.push(this.client.redact(event));
    if (this.pending.length > MAX_PENDING) {
      this.dropped += this.pending.length - MAX_PENDING;
      this.pending.splice(0, this.pending.length - MAX_PENDING);
    }
    this.schedule();
  };

  /** Send everything still queued, then stop accepting events. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.flush();
  }

  private schedule(): void {
    if (this.timer || this.closed) return;
    const wait = Math.max(0, this.lastFlush + this.intervalMs - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
  }

  private flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.sendAll());
    return this.flushing;
  }

  private async sendAll(): Promise<void> {
    this.lastFlush = Date.now();
    if (this.dropped) {
      this.pending.unshift({ type: "note", message: `The container dropped ${this.dropped} events while the factory was unreachable` });
      this.dropped = 0;
    }
    while (this.pending.length) {
      const batch = this.pending.slice(0, RUNNER_LIMITS.eventsPerBatch);
      try {
        await this.client.request("POST", `jobs/${this.jobId}/events`, { json: { events: batch }, retry: "few" });
      } catch (err) {
        // A job the factory no longer runs takes no events; anything else waits for the next flush.
        if (err instanceof FactoryRefused && err.status < 500 && err.status !== 429) this.pending = [];
        else this.schedule();
        return;
      }
      this.pending.splice(0, batch.length);
    }
  }
}
