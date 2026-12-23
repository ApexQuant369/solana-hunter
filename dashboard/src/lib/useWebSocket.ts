"use client";

import { useEffect, useRef } from "react";
import { wsUrl } from "./config";

export interface WsEvent {
  type: "candidate" | "position_open" | "position_close";
  data: Record<string, unknown>;
}

// Reconnect otomatis (backoff tetap 3 detik, cukup buat tool private) kalau koneksi
// putus -- server /ws (fase 5) push event lewat polling DB tiap 3 detik, jadi gak
// ada gunanya reconnect lebih agresif dari itu.
export function useWebSocket(onEvent: (event: WsEvent) => void): void {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closedByCleanup = false;

    function connect(): void {
      socket = new WebSocket(wsUrl());

      socket.onmessage = (event) => {
        try {
          onEventRef.current(JSON.parse(event.data as string));
        } catch {
          // abaikan payload yang bukan JSON valid
        }
      };

      socket.onclose = () => {
        if (!closedByCleanup) reconnectTimer = setTimeout(connect, 3000);
      };

      socket.onerror = () => socket?.close();
    }

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, []);
}
