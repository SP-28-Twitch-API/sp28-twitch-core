import { ApiError } from './errors';

// talks to the express backend --> session cookie goes along automatically
async function request(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError(0, 'NETWORK', "Can't reach the StreamPulse server. Is the backend running?");
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error || `HTTP_${res.status}`, data?.message || 'Something went wrong. Please try again.', data?.fields);
  }
  return data;
}

export const realApi = {
  mode: 'live',
  loginUrl: '/auth/login',
  getMe: () => request('/api/me'),
  getOverlay: () => request('/api/overlay'),
  regenerateOverlay: () => request('/api/overlay/regenerate', { method: 'POST' }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  disconnect: () => request('/api/account/disconnect', { method: 'POST' }),
  deleteAccount: () => request('/api/account', { method: 'DELETE' }),
  // followers, subs, bits and live status from twitch, cached on the server for 30-60s
  getStats: () => request('/api/stats'),
  // stream style + alert settings saved on the server, the obs overlay gets them from there
  getSettings: () => request('/api/settings'),
  saveSettings: (change) => request('/api/settings', { method: 'PUT', body: change }),
  // plays a sample alert on every open overlay, answers { delivered: <how many overlays got it> }
  sendTestAlert: (type, settings) => request('/api/alerts/test', { method: 'POST', body: { type, settings } }),
  // plays a recent real event on the overlay again, answers { delivered }
  replayEvent: (id) => request('/api/events/replay', { method: 'POST', body: { id } })
};