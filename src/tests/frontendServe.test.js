// One-port mode: express serves the built react app next to the api (npm run build, then npm start)
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

// a tiny stand-in for frontend/dist, set before the app loads (jest gives each test file its own modules)
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'sp28-dist-'));
fs.mkdirSync(path.join(dist, 'assets'));
fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root"></div><script type="module" src="/assets/app-abc123.js"></script>');
fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log("app")');
process.env.FRONTEND_DIST = dist;

const app = require('../app');

describe('built frontend on the same port', () => {
  test('react pages get index.html, never cached', async () => {
    for (const page of ['/', '/dashboard', '/alerts', '/overlay/0123456789abcdef0123456789abcdef']) {
      const res = await request(app).get(page);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.text).toContain('<div id="root">');
    }
  });

  test('hashed assets are served with a long cache', async () => {
    const res = await request(app).get('/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  test('a missing asset is a 404, not the html page', async () => {
    const res = await request(app).get('/assets/missing.js');
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('<div id="root">');
  });

  test('api, auth and health still go to the backend', async () => {
    expect((await request(app).get('/api/me')).body.error).toBe('SESSION_EXPIRED');
    expect((await request(app).get('/api/nope')).status).toBe(401); // login is checked before the 404
    expect((await request(app).get('/health')).body.status).toBe('healthy');
    expect((await request(app).get('/auth/login')).status).toBe(302);
  });

  test('pages keep the security headers', async () => {
    const res = await request(app).get('/dashboard');
    expect(res.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});