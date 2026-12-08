import { useEffect, useRef } from 'react';

const MAX_BACKOFF_MS = 30000;
const TOKEN_GONE = 4001; // server: this overlay url was replaced or the account deleted

// keeps the obs overlay connected to the backend (srs 3.3.3)
// reconnects on its own after a server restart or wifi drop: 1s, 2s, 4s ... up to 30s
export function useOverlaySocket(token, { enabled = true, onMessage }) {
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useEffect(() => {
    if (!enabled || !token) return undefined;
    let ws;
    let retryTimer;
    let attempt = 0;
    let stopped = false;

    const connect = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${scheme}://${window.location.host}/ws/overlay?token=${encodeURIComponent(token)}`);
      ws.onopen = () => { attempt = 0; };
      ws.onmessage = (e) => {
        try { handler.current(JSON.parse(e.data)); } catch { /* ignore anything that isn't our json */ }
      };
      ws.onclose = (e) => {
        if (stopped) return;
        if (e.code === TOKEN_GONE) {
          console.info('[StreamPulse] This overlay URL is no longer valid. Copy the new one from the Setup page.');
          return;
        }
        const wait = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
        attempt += 1;
        retryTimer = setTimeout(connect, wait);
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      ws?.close();
    };
  }, [token, enabled]);
}