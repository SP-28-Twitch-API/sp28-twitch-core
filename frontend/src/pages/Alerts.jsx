import { useEffect, useRef, useState } from 'react';
import { api, isDemo } from '../api';
import { useSession } from '../lib/session';
import { useStreamStyle } from '../lib/streamStyles';
import { ALERT_TYPES, LIMITS, PLACEHOLDERS, loadSettings, sampleEvent, saveSettings, validate, intensityOf } from '../lib/alertSettings';
import { playAlertSound } from '../lib/sound';
import AlertCard from '../components/AlertCard';
import Icon from '../components/Icon';

// turn alert types on/off, edit text, duration and sound, preview and send tests (srs 3.3.4, 3.3.5, 3.3.8)
export default function Alerts() {
  const { me, sendToLogin } = useSession();
  const { style } = useStreamStyle();
  const [saved, setSaved] = useState(loadSettings);
  const [draft, setDraft] = useState(saved);
  const [selected, setSelected] = useState('follow');
  const [preview, setPreview] = useState(null);
  const [toast, setToast] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const messageRef = useRef(null);
  const previewTimers = useRef([]);

  const entry = draft[selected];
  // the browser checks first, the server's answer (if it ever disagrees) shows under the same fields
  const serverField = (name) => saveError?.fields?.[`alerts.${selected}.${name}`];
  const errors = { ...validate(entry) };
  if (!errors.message && serverField('message')) errors.message = serverField('message');
  if (!errors.durationSec && serverField('durationSec')) errors.durationSec = serverField('durationSec');
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const valid = Object.keys(errors).length === 0;
  const notAffiliate = me && !me.broadcasterType;

  const update = (type, patch) => setDraft((d) => ({ ...d, [type]: { ...d[type], ...patch } }));

  const flash = (text, warn = false) => {
    setToast({ text, warn });
    setTimeout(() => setToast(null), warn ? 6000 : 3500);
  };

  // the saved copy on the server wins over this browser's copy (srs 3.3.6)
  useEffect(() => {
    let alive = true;
    api().getSettings().then((settings) => {
      if (!alive || !settings.saved) return; // nothing saved yet: keep this browser's copy, login uploads it
      setSaved(settings.alerts);
      setDraft((d) => (JSON.stringify(d) === JSON.stringify(saved) ? settings.alerts : d)); // don't wipe edits in progress
      saveSettings(settings.alerts);
    }).catch(() => {});
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const playPreview = (type = selected) => {
    previewTimers.current.forEach(clearTimeout);
    const event = sampleEvent(type);
    const settings = draft[type];
    setPreview({ event, settings, phase: 'in' });
    if (settings.sound) playAlertSound(type, { intensity: intensityOf(event), style });
    previewTimers.current = [
      setTimeout(() => setPreview((p) => p && { ...p, phase: 'out' }), settings.durationSec * 1000),
      setTimeout(() => setPreview(null), settings.durationSec * 1000 + 600)
    ];
  };

  useEffect(() => () => previewTimers.current.forEach(clearTimeout), []);
  useEffect(() => { playPreview(selected); }, [selected, style]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const { settings, overlays } = await api().saveSettings({ alerts: draft });
      saveSettings(settings.alerts); // local copy for the dashboard feed text
      setSaved(settings.alerts);
      setDraft(settings.alerts); // server trims messages, show exactly what was stored
      flash(overlays ? `Saved and sent to ${overlays} open overlay${overlays === 1 ? '' : 's'}` : 'Saved');
    } catch (err) {
      if (err.status === 401) sendToLogin(err);
      else setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  // the current edits (saved or not) play on the real obs overlay through the server
  const sendTest = async () => {
    try {
      const { delivered } = await api().sendTestAlert(selected, { message: entry.message, durationSec: entry.durationSec, sound: entry.sound });
      if (delivered === null) flash('Test alert sent to open overlay tabs');
      else if (delivered === 0) flash('No overlay is open. Add your overlay URL to OBS (Setup page), then try again.', true);
      else flash(`Test alert sent to ${delivered} overlay${delivered === 1 ? '' : 's'}`);
    } catch (err) {
      if (err.status === 401) sendToLogin(err);
      else flash(err.message, true);
    }
  };

  const insert = (token) => {
    const el = messageRef.current;
    const start = el?.selectionStart ?? entry.message.length;
    const end = el?.selectionEnd ?? entry.message.length;
    update(selected, { message: entry.message.slice(0, start) + token + entry.message.slice(end) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + token.length, start + token.length); });
  };

  return (
    <div className="page alerts-page">
      <header className="page-head">
        <div>
          <h1 className="display">Alerts</h1>
          <p className="muted">Choose which alerts show on stream and how they look and sound.</p>
        </div>
        <div className="page-actions">
          {toast ? <span className={`toast ${toast.warn ? 'toast-warn' : ''}`} role="status"><Icon name={toast.warn ? 'warning' : 'check'} size={16} />{toast.text}</span> : null}
          <button type="button" className="btn btn-ghost" disabled={!dirty} onClick={() => setDraft(saved)}>Undo changes</button>
          <button type="button" className="btn btn-primary" disabled={!dirty || !valid || saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </header>

      <div className="alerts-layout">
        <nav className="card alert-list" aria-label="Alert types">
          {ALERT_TYPES.map(({ type, label, icon, needsAffiliate }) => (
            <div key={type} className={`alert-row ${selected === type ? 'is-selected' : ''}`}>
              <button type="button" className="alert-row-main" onClick={() => setSelected(type)} aria-current={selected === type}>
                <span className="feed-icon"><Icon name={icon} size={18} /></span>
                <span className="alert-row-label">
                  {label}
                  {needsAffiliate && notAffiliate ? <span className="muted small">Affiliate/Partner only</span> : null}
                </span>
              </button>
              <label className="switch" title={draft[type].enabled ? 'On' : 'Off'}>
                <input type="checkbox" checked={draft[type].enabled} onChange={(e) => update(type, { enabled: e.target.checked })} />
                <span className="switch-track" aria-hidden="true" />
                <span className="sr-only">{label} alerts {draft[type].enabled ? 'on' : 'off'}</span>
              </label>
            </div>
          ))}
        </nav>

        <section className="card editor" aria-label="Edit alert">
          <div className="field">
            <label htmlFor="alert-message">Message</label>
            <input
              id="alert-message"
              ref={messageRef}
              className={`input ${errors.message ? 'has-error' : ''}`}
              value={entry.message}
              maxLength={LIMITS.messageMax + 20}
              onChange={(e) => update(selected, { message: e.target.value })}
            />
            <div className="field-foot">
              <div className="chips">
                {PLACEHOLDERS.map((p) => <button key={p} type="button" className="chip" onClick={() => insert(p)}>{p}</button>)}
              </div>
              <span className={`muted small ${entry.message.length > LIMITS.messageMax ? 'text-danger' : ''}`}>{entry.message.length}/{LIMITS.messageMax}</span>
            </div>
            {errors.message ? <p className="field-error">{errors.message}</p> : null}
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="alert-duration">Show for <strong>{entry.durationSec}s</strong></label>
              <input
                id="alert-duration"
                type="range"
                min={LIMITS.durationMin}
                max={LIMITS.durationMax}
                value={entry.durationSec}
                onChange={(e) => update(selected, { durationSec: Number(e.target.value) })}
              />
            </div>
            <div className="field">
              <span className="label">Sound</span>
              <button type="button" className={`btn btn-ghost ${entry.sound ? 'is-on' : ''}`} onClick={() => update(selected, { sound: !entry.sound })} aria-pressed={entry.sound}>
                <Icon name={entry.sound ? 'sound' : 'mute'} size={18} />{entry.sound ? 'On' : 'Off'}
              </button>
            </div>
          </div>

          <div className="stage" aria-label="Preview">
            <span className="stage-label">Preview · your stream</span>
            <div className="stage-slot">
              {preview ? <AlertCard key={preview.event.id} event={preview.event} settings={preview.settings} phase={preview.phase} style={style} /> : null}
            </div>
          </div>

          <div className="editor-actions">
            <button type="button" className="btn btn-ghost" onClick={() => playPreview()}><Icon name="play" size={18} />Play preview</button>
            <button type="button" className="btn btn-ghost" onClick={sendTest}><Icon name="send" size={18} />Send test to overlay</button>
          </div>
          {saveError && !saveError.fields ? <div className="notice notice-warn" role="status"><Icon name="warning" size={18} /><span>{saveError.message}</span></div> : null}
          <p className="muted small">
            {isDemo()
              ? 'Demo mode: settings stay in this browser and tests go to overlay tabs open here.'
              : 'Settings are saved to your StreamPulse account. Your OBS overlay picks up changes as soon as you save.'}
          </p>
        </section>
      </div>
    </div>
  );
}