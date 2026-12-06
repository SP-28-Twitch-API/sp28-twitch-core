import { useEffect, useRef, useState } from 'react';
import { api, isDemo } from '../api';
import { mockApi } from '../api/mock';
import { demoChat, demoEvent } from './demoFeed';
import { loadSettings } from './alertSettings';
import { sendToOverlay } from './overlayBus';
import { useSession } from './session';

const MAX_EVENTS = 50; // sdd 5.5: keep the feed small on long streams
const MAX_CHAT = 100; // only the latest 100 lines, chat is never saved to disk
const SPARK_POINTS = 36; // 36 samples x 5 s = the last 3 minutes
const MAX_RETRY_MS = 30000;

// server eventsub state --> what the dashboard pill shows
const STATE_TO_STATUS = {
  idle: 'connecting',
  connecting: 'connecting',
  connected: 'connected',
  reconnecting: 'reconnecting',
  stopped: 'disconnected',
  needs_login: 'needs_login',
  disabled: 'off'
};

// newest first, no duplicates (a reconnect's hello repeats what we already have)
const mergeEvents = (incoming, current) => {
  const seen = new Set();
  return [...incoming, ...current]
    .filter((e) => !seen.has(e.id) && seen.add(e.id))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, MAX_EVENTS);
};

// live events, chat and connection status for the dashboard (srs 3.2.4, 3.2.5, 3.4.1, 3.4.2)
// live mode: server-sent events from /api/events/stream, demo mode: made up right here
export function useLiveFeed() {
  const demo = isDemo();
  const { sendToLogin } = useSession();
  const [status, setStatus] = useState(demo ? 'connected' : 'waiting');
  const [events, setEvents] = useState([]);
  const [chat, setChat] = useState([]);
  const [mpm, setMpm] = useState(0);
  const [spark, setSpark] = useState(() => Array(SPARK_POINTS).fill(0));
  const [gap, setGap] = useState(false);
  const [streamTick, setStreamTick] = useState(0); // bumps on live/offline so the dashboard reloads stats
  const chatTimes = useRef([]);
  const loginRef = useRef(sendToLogin);
  loginRef.current = sendToLogin;

  const chatIds = useRef(new Set());

  // add chat lines once each (a reconnect's hello repeats recent chat), and count them for msg/min
  const addChat = (lines) => {
    const fresh = lines.filter((m) => !chatIds.current.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => chatIds.current.add(m.id));
    if (chatIds.current.size > MAX_CHAT * 5) chatIds.current = new Set([...chatIds.current].slice(-MAX_CHAT));
    chatTimes.current.push(...fresh.map((m) => m.ts));
    setChat((list) => [...list, ...fresh].slice(-MAX_CHAT));
  };

  // ---- live mode ----
  useEffect(() => {
    if (demo) return undefined;
    const openedAt = Date.now();
    let gapSeen = null;
    let source;
    let retryTimer;
    let attempt = 0;
    let stopped = false;

    const applyStatus = (s) => {
      if (!s) return;
      setStatus(STATE_TO_STATUS[s.state] || 'disconnected');
      // twitch connection dropped and came back while this page was open --> some events may be missing
      if (s.lastGapAt && s.lastGapAt !== gapSeen && Date.parse(s.lastGapAt) > openedAt) {
        gapSeen = s.lastGapAt;
        setGap(true);
      }
    };

    // a closed stream can mean the login ended: /api/me answers 401 and the session sends them to log in
    const checkLogin = () => api().getMe().catch((err) => { if (err.status === 401) loginRef.current(err); });

    const connect = () => {
      source = new EventSource('/api/events/stream', { withCredentials: true });
      const on = (kind, fn) => source.addEventListener(kind, (e) => {
        try { fn(JSON.parse(e.data)); } catch { /* ignore a broken message */ }
      });

      on('hello', (d) => {
        attempt = 0;
        applyStatus(d.status);
        setEvents((current) => mergeEvents(d.events || [], current));
        addChat(d.chat || []);
      });
      on('event', (event) => setEvents((current) => mergeEvents([event], current)));
      on('chat', (line) => addChat([line]));
      on('status', applyStatus);
      on('stream', () => setStreamTick((t) => t + 1));
      on('ended', () => {
        stopped = true;
        source.close();
        setStatus('disconnected');
        checkLogin();
      });

      source.onerror = () => {
        if (stopped) return;
        if (source.readyState === EventSource.CONNECTING) {
          setStatus('reconnecting'); // our server went away for a moment, the browser retries by itself
          return;
        }
        // refused (401, too many tabs) or closed for good: check the login, then retry with backoff
        setStatus('disconnected');
        checkLogin();
        retryTimer = setTimeout(connect, Math.min(MAX_RETRY_MS, 2000 * 2 ** attempt));
        attempt += 1;
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      source?.close();
    };
  }, [demo]);

  // ---- demo mode ----
  useEffect(() => {
    if (!demo) return undefined;
    let alive = true;

    const pushEvent = (event) => {
      mockApi.bump(event);
      setEvents((list) => [event, ...list].slice(0, MAX_EVENTS));
      const settings = loadSettings()[event.type];
      if (settings?.enabled) sendToOverlay({ type: 'alert', event, settings });
    };
    const pushChat = (msg) => {
      addChat([msg]);
      sendToOverlay({ type: 'chat', message: msg });
    };

    // a believable chat history for the sparkline, and a few lines right away so the screen isn't empty
    setSpark(Array.from({ length: SPARK_POINTS }, (_, i) => Math.max(1, Math.round(9 + 5 * Math.sin(i / 4) + Math.random() * 4))));
    for (let i = 0; i < 6; i++) pushChat({ ...demoChat(), ts: Date.now() - (6 - i) * 4000 });
    setEvents([demoEvent(), demoEvent(), demoEvent()].map((e, i) => ({ ...e, ts: Date.now() - (i + 1) * 45000 })));

    const loop = (fn, min, max) => {
      let t;
      const tick = () => { if (!alive) return; fn(); t = setTimeout(tick, min + Math.random() * (max - min)); };
      t = setTimeout(tick, min);
      return () => clearTimeout(t);
    };
    const stopEvents = loop(() => pushEvent(demoEvent()), 4000, 9000);
    const stopChat = loop(() => pushChat(demoChat()), 700, 2200);

    return () => { alive = false; stopEvents(); stopChat(); };
  }, [demo]);

  // messages per minute (srs 3.4.2): count the last 60 s, refresh every second, sample every 5 s
  useEffect(() => {
    let ticks = 0;
    const timer = setInterval(() => {
      const cutoff = Date.now() - 60000;
      chatTimes.current = chatTimes.current.filter((t) => t >= cutoff);
      const now = chatTimes.current.length;
      setMpm(now);
      if (++ticks % 5 === 0) setSpark((s) => [...s.slice(1), now]);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // demo control: pretend the connection dropped and came back (srs 3.2.5)
  const simulateDrop = () => {
    if (!demo) return;
    setStatus('reconnecting');
    setTimeout(() => { setStatus('connected'); setGap(true); }, 2500);
  };

  // play a feed event on the overlay again: live goes through the server so obs gets it too
  const replay = async (event) => {
    if (!demo) return api().replayEvent(event.id);
    const settings = loadSettings()[event.type];
    sendToOverlay({ type: 'alert', event: { ...event, id: `${event.id}-replay-${Date.now()}` }, settings: { ...settings, enabled: true } });
    return { delivered: null };
  };

  return { status, events, chat, mpm, spark, gap, dismissGap: () => setGap(false), simulateDrop, replay, streamTick, demo };
}