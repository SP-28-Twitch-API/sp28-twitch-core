const { WebSocketServer, WebSocket } = require('ws');
const userStore = require('../store/userStore');
const settingsService = require('./settingsService');

// live line from the server to each streamer's obs overlay (srs 3.3.3, sdd 5.2)
// the overlay connects to /ws/overlay?token=<overlay token>, the token is the only "login" obs has
// the server only talks, anything the overlay sends is ignored
const PATH = '/ws/overlay';
const MAX_PER_CHANNEL = 5; // obs + a preview tab or two is plenty
const HEARTBEAT_MS = 30 * 1000;
const CLOSE_TOKEN_GONE = 4001; // overlay url was regenerated or the account deleted --> stop retrying

const reject = (socket, status, text) => {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

class OverlayHub {
  constructor() {
    this.wss = null;
    this.clients = new Map(); // broadcasterId -> Set of sockets
    this.heartbeat = null;
  }

  start() {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

    // drop overlays that stopped answering pings (obs closed, laptop asleep)
    this.heartbeat = setInterval(() => {
      for (const set of this.clients.values()) {
        for (const ws of set) {
          if (!ws.isAlive) { ws.terminate(); continue; }
          ws.isAlive = false;
          ws.ping();
        }
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  // server.js sends every websocket upgrade here first, returns false if it isn't ours
  handleUpgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== PATH) return false;
    this.start();

    const token = url.searchParams.get('token') || '';
    const user = userStore.findByOverlayToken(token);
    if (!user) {
      reject(socket, 401, 'Unauthorized');
      return true;
    }
    const id = user.broadcasterId;
    if ((this.clients.get(id) || new Set()).size >= MAX_PER_CHANNEL) {
      reject(socket, 429, 'Too Many Requests');
      return true;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnect(ws, id, token));
    return true;
  }

  onConnect(ws, id, token) {
    ws.isAlive = true;
    ws.overlayToken = token;
    if (!this.clients.has(id)) this.clients.set(id, new Set());
    this.clients.get(id).add(ws);

    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', () => {}); // nothing to read from an overlay
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      const set = this.clients.get(id);
      if (!set) return;
      set.delete(ws);
      if (!set.size) this.clients.delete(id);
    });

    // first message: the saved look and alert settings, so obs never needs browser storage
    this.sendTo(ws, { type: 'hello', settings: settingsService.current(userStore.get(id)) });
  }

  sendTo(ws, message) {
    if (ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  }

  // send to every overlay of one streamer, returns how many got it
  send(broadcasterId, message) {
    const id = String(broadcasterId);
    const user = userStore.get(id);
    let delivered = 0;
    for (const ws of this.clients.get(id) || []) {
      // a socket opened with an old url never gets anything new
      if (!user || ws.overlayToken !== user.overlayToken) continue;
      if (this.sendTo(ws, message)) delivered += 1;
    }
    return delivered;
  }

  count(broadcasterId) {
    return (this.clients.get(String(broadcasterId)) || new Set()).size;
  }

  // overlay url regenerated or account deleted: close every overlay of that streamer
  closeFor(broadcasterId, reason = 'Overlay link changed') {
    for (const ws of this.clients.get(String(broadcasterId)) || []) ws.close(CLOSE_TOKEN_GONE, reason);
  }

  // shutdown and tests
  close() {
    for (const set of this.clients.values()) for (const ws of set) ws.terminate();
    this.clients.clear();
    clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (this.wss) this.wss.close();
    this.wss = null;
  }
}

module.exports = new OverlayHub();
module.exports.PATH = PATH;
module.exports.CLOSE_TOKEN_GONE = CLOSE_TOKEN_GONE;