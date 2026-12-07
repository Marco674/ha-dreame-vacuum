export interface MiotProperty {
  did: string;
  siid: number;
  piid: number;
  value?: unknown;
  code?: number;
}

export interface MiotActionResult {
  code?: number;
  out?: unknown[];
  [key: string]: unknown;
}

/** A transport able to send miIO / MIoT RPC commands to the vacuum. */
export interface DreameTransport {
  readonly name: string;
  /** Value of the "did" field used for set_properties / action calls (cloud did for Dreame cloud). */
  commandDid(siid: number, id: number): string;
  send(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  close(): void;
}

export class DreameError extends Error {}

/** Minimal logger interface (Homebridge's Logging satisfies it). */
export interface Logger {
  info(message: string, ...params: unknown[]): void;
  warn(message: string, ...params: unknown[]): void;
  error(message: string, ...params: unknown[]): void;
  debug(message: string, ...params: unknown[]): void;
}
