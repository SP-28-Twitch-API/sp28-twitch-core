import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from '../router';
import { isDemo } from '../api';
import { useStreamStyle } from '../lib/streamStyles';
import { onOverlayMessage } from '../lib/overlayBus';
import { useOverlaySocket } from '../lib/useOverlaySocket';
import { intensityOf, loadSettings } from '../lib/alertSettings';
import { playAlertSound } from '../lib/sound';
import AlertCard from '../components/AlertCard';
import { demoChat, demoEvent } from '../lib/demoFeed';

const EXIT_MS = 600; // matches the leave animation in alerts.css
const GAP_MS = 400; // short breather between queued alerts
const SEEN_MAX = 200; // remember recent ids so duplicates are ignored

// the page obs loads as a browser source: fully transparent until an alert plays (srs 3.3.3, 3.3.7, 3.3.9)
// url: /overlay/<token>?style=pulse&widgets=alerts,chat
// live: settings, style and alerts come from the backend websocket
// ?demo=1: plays made-up alerts on its own, no backend needed (obs demos and recordings)
export default function Overlay({ token }) {
  const { query } = useRouter();
  const { style, applyStyle } = useStreamStyle();
  const widgets = (query.get('widgets') || 'alerts').split(',');
  const showChat = widgets.includes('chat');
  const demo = query.get('demo') === '1';

  const [current, setCurrent] = useState(null);
  const [chat, setChat] = useState([]);
  const queue = useRef([]);
  const busy = useRef(false);
  const seen = useRef([]);
  const settingsRef = useRef(loadSettings());
  const styleRef = useRef(style);
  styleRef.current = style;

  // transparent page, nothing visible while idle
  useEffect(() => {
    document.documentElement.classList.add('overlay-mode');
    return () => document.documentElement.classList.remove('overlay-mode');
  }, []);

  // play the next queued alert, one at a time (fifo)
  const next = useCallback(() => {
    const item = queue.current.shift();
    if (!item) { busy.current = false; return; }
    busy.current = true;
    setCurrent({ ...item, phase: 'in' });
    if (item.settings.sound) playAlertSound(item.event.type, { intensity: intensityOf(item.event), style: styleRef.current });
    const showFor = item.settings.durationSec * 1000;
    setTimeout(() => setCurrent((c) => c && { ...c, phase: 'out' }), showFor);
    setTimeout(() => { setCurrent(null); setTimeout(next, GAP_MS); }, showFor + EXIT_MS);
  }, []);

  const enqueue = useCallback((event, settings) => {
    if (!event?.id || seen.current.includes(event.id)) return;
    seen.current = [...seen.current, event.id].slice(-SEEN_MAX);
    if (!settings?.enabled) return;
    queue.current.push({ event, settings });
    if (!busy.current) next();
  }, [next]);

  // one handler for the backend websocket and for dashboard tabs in this browser
  const handle = useCallback((msg) => {
    if (msg.type === 'hello' || msg.type === 'settings') {
      const s = msg.settings || {};
      if (s.alerts) settingsRef.current = s.alerts;
      else if (s.follow) settingsRef.current = s; // older dashboard tabs send just the alerts
      if (s.style) applyStyle(s.style); // streamer changed style --> obs switches without a new url
    }
    if (msg.type === 'alert') enqueue(msg.event, msg.settings || settingsRef.current[msg.event?.type]);
    if (msg.type === 'chat' && showChat) {
      setChat((list) => [...list, { ...msg.message, shownAt: Date.now() }].slice(-6));
    }
  }, [applyStyle, enqueue, showChat]);

  useOverlaySocket(token, { enabled: !demo && !isDemo(), onMessage: handle });

  useEffect(() => onOverlayMessage(handle), [handle]);

  // ?demo=1: make up an alert every few seconds right here, so obs needs nothing else running
  useEffect(() => {
    if (!demo) return undefined;
    const timers = [];
    const loop = (fn, min, max) => {
      const tick = () => { fn(); timers.push(setTimeout(tick, min + Math.random() * (max - min))); };
      timers.push(setTimeout(tick, 1500));
    };
    loop(() => { const e = demoEvent(); enqueue(e, settingsRef.current[e.type]); }, 5000, 9000);
    if (showChat) loop(() => setChat((list) => [...list, { ...demoChat(), shownAt: Date.now() }].slice(-6)), 1200, 2600);
    return () => timers.forEach(clearTimeout);
  }, [demo, showChat, enqueue]);

  // chat ticker lines fade out after 20 s
  useEffect(() => {
    if (!showChat) return undefined;
    const t = setInterval(() => setChat((list) => list.filter((m) => Date.now() - m.shownAt < 20000)), 1000);
    return () => clearInterval(t);
  }, [showChat]);

  return (
    <div className="overlay-root" data-style={style}>
      <div className="overlay-alert-slot">
        {current ? <AlertCard key={current.event.id} event={current.event} settings={current.settings} phase={current.phase} style={style} /> : null}
      </div>
      {showChat && chat.length ? (
        <ul className="overlay-chat">
          {chat.map((m) => (
            <li key={m.id}><span style={{ color: m.color }}>{m.user}</span> {m.text}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}