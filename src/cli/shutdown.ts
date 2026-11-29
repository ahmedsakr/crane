import type { FactoryStopCause } from "@crane/factory/runtime";

export type SupervisedStop = Exclude<FactoryStopCause, { kind: "requested" | "unexpected" }>;

export function signalStopCause(signal: "SIGINT" | "SIGTERM"): SupervisedStop {
  return signal === "SIGINT" ? { kind: "operator" } : { kind: "signal", signal };
}

export function shutdownRequest(cause: SupervisedStop) {
  return { type: "crane:stop", cause };
}

export function requestedStop(message: unknown): SupervisedStop | undefined {
  if (!message || typeof message !== "object" || !("type" in message) || message.type !== "crane:stop" || !("cause" in message)) return;
  const { cause } = message;
  if (!cause || typeof cause !== "object" || !("kind" in cause)) return;
  if (cause.kind === "operator" || cause.kind === "supervisor") return { kind: cause.kind };
  if (cause.kind === "signal" && "signal" in cause && cause.signal === "SIGTERM") return { kind: cause.kind, signal: cause.signal };
  if (cause.kind === "rebuild" && "head" in cause && typeof cause.head === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(cause.head)) {
    return { kind: cause.kind, head: cause.head };
  }
}
