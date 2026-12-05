import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, isDemo } from '../api';
import { useRouter } from '../router';
import { useStreamStyle } from './streamStyles';
import { loadSettings, saveSettings as cacheAlerts } from './alertSettings';

const SessionContext = createContext(null);

// loads the logged in channel once for every page inside the app shell
// no login --> login page and twitch access removed --> login page with a plain message (srs 3.1.7)
export function SessionProvider({ children }) {
  const { navigate } = useRouter();
  const { style, applyStyle } = useStreamStyle();
  const styleRef = useRef(style);
  styleRef.current = style;
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);

  const sendToLogin = useCallback((err) => {
    const reason = err?.code === 'REAUTH_REQUIRED' ? '?reason=expired' : '';
    navigate(`/login${reason}`, { replace: true });
  }, [navigate]);

  const load = useCallback(async () => {
    setError(null);
    try {
      setMe(await api().getMe());
    } catch (err) {
      if (err.status === 401) sendToLogin(err);
      else setError(err);
      return;
    }
    // saved style + alert settings follow the streamer to any browser (srs 3.3.6)
    try {
      const settings = await api().getSettings();
      if (!settings.saved) {
        // first login since settings moved to the server: upload what this browser had, once
        await api().saveSettings({ style: styleRef.current, alerts: loadSettings() });
        return;
      }
      applyStyle(settings.style);
      cacheAlerts(settings.alerts); // dashboard feed text reads this copy
    } catch { /* keep this browser's copy, the alerts page shows the error if it matters */ }
  }, [sendToLogin, applyStyle]);

  useEffect(() => { load(); }, [load]);

  return (
    <SessionContext.Provider value={{ me, error, reload: load, demo: isDemo(), sendToLogin }}>
      {children}
    </SessionContext.Provider>
  );
}

export const useSession = () => useContext(SessionContext);