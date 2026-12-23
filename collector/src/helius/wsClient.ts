import WebSocket from "ws";
import { config } from "../config.js";
import { setWsConnected } from "../metrics.js";

export interface LogsNotification {
  signature: string;
  err: unknown;
  logs: string[];
}

interface Subscription {
  mentions: string;
  onNotification: (value: LogsNotification) => void;
  serverSubId: number | null;
}

const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

// Client WebSocket manual ke Helius (bukan pakai Connection.onLogs bawaan @solana/web3.js)
// supaya kita punya kontrol penuh atas reconnect + backoff + logging tiap disconnect,
// sesuai requirement fase 2.
export class HeliusWsClient {
  private ws: WebSocket | null = null;
  private wsEndpointIndex = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private nextRequestId = 1;
  private subscriptions: Subscription[] = [];
  // Provider boleh mendeduplikasi dua logsSubscribe identik dan mengembalikan
  // server subscription ID yang sama. Karena Pump.fun dipakai oleh subscriber
  // token-create dan migration, satu ID harus dapat dispatch ke keduanya.
  private subIdToIndexes = new Map<number, number[]>();
  private closedByUser = false;

  connect(): void {
    this.closedByUser = false;
    this.reconnectTimer = null;
    const endpoints = this.endpoints();
    const endpoint = endpoints[this.wsEndpointIndex];
    const endpointName = this.wsEndpointIndex === 0 ? "helius" : "solana-public";
    console.log(`[helius-ws] connecting (${endpointName})...`);
    this.ws = new WebSocket(endpoint);

    this.ws.on("open", () => {
      console.log(`[helius-ws] connected (${endpointName})`);
      setWsConnected(true);
      this.reconnectAttempt = 0;
      this.resubscribeAll();
    });

    this.ws.on("message", (raw) => this.handleMessage(raw.toString()));

    this.ws.on("close", (code, reason) => {
      setWsConnected(false);
      console.warn(`[helius-ws] disconnected (code=${code} reason=${reason.toString()})`);
      this.subIdToIndexes.clear();
      for (const sub of this.subscriptions) sub.serverSubId = null;
      if (!this.closedByUser) {
        // unexpected-response sudah memilih endpoint berikutnya sebelum
        // terminate() memicu close; jangan maju dua kali.
        if (!this.reconnectTimer) this.useNextEndpoint();
        this.scheduleReconnect();
      }
    });

    // Tanpa handler ini respons HTTP (terutama 429) hanya terlihat sebagai
    // reconnect tanpa sebab dan socket dapat menggantung sebelum event close.
    this.ws.on("unexpected-response", (_request, response) => {
      console.error(
        `[helius-ws] handshake rejected (${endpointName}, HTTP ${response.statusCode} ${response.statusMessage ?? ""})`,
      );
      response.resume();
      setWsConnected(false);
      this.useNextEndpoint();
      this.scheduleReconnect();
      this.ws?.terminate();
    });

    this.ws.on("error", (err) => {
      console.error("[helius-ws] error:", err.message);
    });
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.closedByUser) return;
    const delay = Math.min(BASE_DELAY_MS * 2 ** this.reconnectAttempt, MAX_DELAY_MS);
    const jitter = Math.random() * 500;
    this.reconnectAttempt += 1;
    console.log(`[helius-ws] reconnect attempt #${this.reconnectAttempt} in ${Math.round(delay + jitter)}ms`);
    this.reconnectTimer = setTimeout(() => this.connect(), delay + jitter);
  }

  private endpoints(): string[] {
    return [...new Set([config.heliusWsUrl, config.fallbackWsUrl])];
  }

  private useNextEndpoint(): void {
    const count = this.endpoints().length;
    this.wsEndpointIndex = (this.wsEndpointIndex + 1) % count;
  }

  /** Subscribe ke logs yang menyebut satu address (program ID atau wallet address). */
  subscribeLogs(mentions: string, onNotification: (value: LogsNotification) => void): void {
    const sub: Subscription = { mentions, onNotification, serverSubId: null };
    this.subscriptions.push(sub);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendSubscribeRequest(this.subscriptions.length - 1);
    }
  }

  private resubscribeAll(): void {
    this.subscriptions.forEach((_, index) => this.sendSubscribeRequest(index));
  }

  private sendSubscribeRequest(index: number): void {
    const sub = this.subscriptions[index];
    const requestId = this.nextRequestId++;
    this.pendingSubRequests.set(requestId, index);
    this.send({
      jsonrpc: "2.0",
      id: requestId,
      method: "logsSubscribe",
      params: [{ mentions: [sub.mentions] }, { commitment: "confirmed" }],
    });
  }

  private pendingSubRequests = new Map<number, number>();

  private send(payload: unknown): void {
    this.ws?.send(JSON.stringify(payload));
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    // Balasan atas request logsSubscribe: { id, result: <subscription id> }
    if (typeof msg.id === "number" && typeof msg.result === "number") {
      const index = this.pendingSubRequests.get(msg.id);
      if (index !== undefined) {
        this.subscriptions[index].serverSubId = msg.result;
        const indexes = this.subIdToIndexes.get(msg.result) ?? [];
        if (!indexes.includes(index)) indexes.push(index);
        this.subIdToIndexes.set(msg.result, indexes);
        this.pendingSubRequests.delete(msg.id);
        console.log(`[helius-ws] subscription active (${this.subscriptions[index].mentions})`);
      }
      return;
    }

    if (typeof msg.id === "number" && msg.error) {
      const index = this.pendingSubRequests.get(msg.id);
      if (index !== undefined) {
        console.error(
          `[helius-ws] subscription rejected (${this.subscriptions[index].mentions}): ` +
            `${msg.error.code ?? "unknown"} ${msg.error.message ?? "unknown error"}`,
        );
        this.pendingSubRequests.delete(msg.id);
      }
      return;
    }

    // Notifikasi log baru: { method: "logsNotification", params: { subscription, result: { value } } }
    if (msg.method === "logsNotification") {
      const subId = msg.params?.subscription;
      const indexes = this.subIdToIndexes.get(subId);
      if (!indexes) return;
      const value = msg.params.result?.value as LogsNotification | undefined;
      if (value) {
        for (const index of indexes) this.subscriptions[index].onNotification(value);
      }
    }
  }
}
