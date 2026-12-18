const { Room } = require('colyseus');

const H = 12; // arena half size (same as the game)
const OB = [[-7, -6], [8, 5], [-4, 8], [6, -8]].map(([x, z]) => ({ x, z, r: 1.05 }));
const COL = [0x1e5bff, 0xe5252a, 0xffc61a, 0x8a3ffc, 0x22c55e, 0xff7a1a, 0xff5fa2, 0x19c3d6];
const SW = [...COL, 0xffffff, 0x2b2b3a, 0x8d5a3b];
const HATS = ['none', 'crown', 'cap', 'party', 'tophat'];
const MAX = 8, MIN = 2;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = v => Math.round(v * 100) / 100;
const num = v => { v = +v; return Number.isFinite(v) ? clamp(v, -1, 1) : 0; };
const int = (v, d) => (Number.isInteger(v) && v >= 0 && v <= 0xffffff ? v : d);

function cleanName(n) {
  n = String(n || '').replace(/[^\w \-.]/g, '').trim().slice(0, 12);
  return n || 'Player';
}
function cleanLook(l) {
  l = l || {};
  return {
    color: int(l.color, COL[0]),
    iris: int(l.iris, 0x5a3a1e),
    hat: HATS.includes(l.hat) ? l.hat : 'none',
    shades: l.shades === true,
  };
}

class RumbleRoom extends Room {
  maxClients = MAX;

  onCreate(options) {
    this.code = String(options.code || '').toUpperCase().slice(0, 4);
    this.players = new Map();   // sessionId -> player
    this.cl = new Map();        // sessionId -> client
    this.hostId = null;
    this.phase = 'lobby';       // lobby | cd | play | over
    this.el = 0; this.cdT = 0; this.cnt = 0; this.snapT = 0;
    this.setPatchRate(null);    // we don't use Colyseus state, only messages

    this.onMessage('hello', (c) => this.sendRoster(c));
    this.onMessage('in', (c, m) => {
      const p = this.players.get(c.sessionId);
      if (!p || !m) return;
      p.q.x = num(m.x); p.q.z = num(m.z);
      if (m.pu) p.q.pu = true;
      if (m.ju) p.q.ju = true;
    });
    this.onMessage('start', (c) => {
      if (c.sessionId === this.hostId && this.phase === 'lobby' && this.activePlayers().length >= MIN) this.startMatch();
    });
    this.onMessage('again', (c) => {
      if (this.phase === 'over') this.toLobby();
      else if (this.phase === 'lobby') c.send('phase', { ph: 'lobby' });
    });

    this.setSimulationInterval((ms) => this.tick(Math.min(ms, 50) / 1000), 1000 / 60);
  }

  onAuth(client, options) {
    if (this.phase !== 'lobby') throw new Error('Game already started');
    return true;
  }

  onJoin(client, options) {
    const look = cleanLook(options.look);
    const used = new Set(this.activePlayers().map(p => p.look.color));
    if (used.has(look.color)) look.color = SW.find(c => !used.has(c));
    const p = {
      id: client.sessionId, name: cleanName(options.name), look, left: false,
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, stun: 0, pc: 0, pt: 0, gr: true,
      alive: true, ko: 0, place: 0, lastBy: null, lastT: 0,
      in: { x: 0, z: 0 }, q: { x: 0, z: 0, pu: false, ju: false },
    };
    this.players.set(client.sessionId, p);
    this.cl.set(client.sessionId, client);
    if (!this.hostId) this.hostId = client.sessionId;
    this.broadcastRoster();
  }

  onLeave(client) {
    const p = this.players.get(client.sessionId);
    this.cl.delete(client.sessionId);
    if (!p) return;
    p.left = true;
    if ((this.phase === 'play' || this.phase === 'cd') && p.alive) this.out(p);
    if (this.phase === 'lobby') this.players.delete(client.sessionId);
    if (this.hostId === client.sessionId) {
      const n = this.activePlayers()[0];
      this.hostId = n ? n.id : null;
    }
    this.broadcastRoster();
  }

  activePlayers() { return [...this.players.values()].filter(p => !p.left); }

  rosterMsg() {
    return {
      list: this.activePlayers().map(p => ({ id: p.id, name: p.name, look: p.look })),
      host: this.hostId, code: this.code,
    };
  }
  broadcastRoster() { this.broadcast('roster', this.rosterMsg()); }
  sendRoster(c) { c.send('roster', this.rosterMsg()); }

  startMatch() {
    const list = this.activePlayers();
    this.phase = 'cd'; this.cdT = 3.2; this.el = 0; this.cnt = list.length;
    const pos = {};
    list.forEach((p, i) => {
      const a = i / list.length * Math.PI * 2;
      Object.assign(p, {
        x: Math.sin(a) * 7.5, z: Math.cos(a) * 7.5, y: 0, vx: 0, vy: 0, vz: 0, yaw: a + Math.PI,
        stun: 0, pc: 0, pt: 0, gr: true, alive: true, ko: 0, place: 0, lastBy: null, lastT: 0,
        in: { x: 0, z: 0 },
      });
      p.q.x = p.q.z = 0; p.q.pu = p.q.ju = false;
      pos[p.id] = [r2(p.x), r2(p.z), r2(p.yaw)];
    });
    this.broadcast('phase', { ph: 'cd', pos });
  }

  toLobby() {
    for (const [id, p] of this.players) if (p.left) this.players.delete(id);
    this.phase = 'lobby';
    this.broadcast('phase', { ph: 'lobby' });
    this.broadcastRoster();
  }

  tick(dt) {
    if (this.phase === 'cd') {
      this.cdT -= dt; this.step(dt, false);
      if (this.cdT <= 0 && this.phase === 'cd') { this.phase = 'play'; this.broadcast('phase', { ph: 'play' }); }
    } else if (this.phase === 'play') {
      this.el += dt; this.step(dt, true);
    } else return;

    this.snapT += dt;
    if (this.snapT >= 0.05) {
      this.snapT = 0;
      const s = { p: {} };
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        s.p[p.id] = [r2(p.x), r2(p.y), r2(p.z), r2(p.vx), r2(p.vy), r2(p.vz), r2(p.yaw),
          r2(Math.max(0, p.stun)), r2(Math.max(0, p.pt)), r2(Math.max(0, p.pc)), p.gr ? 1 : 0];
      }
      this.broadcast('s', s);
    }
  }

  punch(p, A) {
    if (p.pc > 0 || p.stun > 0) return;
    p.pc = .55; p.pt = .25;
    this.broadcast('action', { id: p.id, type: 'punch' });
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    for (const q of A) {
      if (q === p || !q.alive) continue;
      const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
      if (d < 2.2 && d > 0 && (dx * fx + dz * fz) / d > .25) {
        q.vx = dx / d * 15; q.vz = dz / d * 15; q.vy = 5; q.gr = false; q.stun = 1.1;
        q.lastBy = p; q.lastT = this.el;
        const c = this.cl.get(q.id); if (c) c.send('hit');
      }
    }
  }

  out(p) {
    p.alive = false; p.place = this.cnt; this.cnt--;
    const by = p.lastBy && this.el - p.lastT < 5 ? p.lastBy : null;
    if (by) by.ko++;
    this.broadcast('out', { id: p.id, by: by ? by.id : null, place: p.place });
    if (this.cnt <= 1) this.finish();
  }

  finish() {
    if (this.phase === 'over') return;
    const w = [...this.players.values()].find(p => p.alive);
    if (w) w.place = 1;
    this.phase = 'over';
    this.cnt = w ? 1 : 0;
    const res = [...this.players.values()].map(p => ({ id: p.id, place: p.place || 1, ko: p.ko, alive: p.alive }));
    this.broadcast('over', { res, el: r2(this.el) });
    this.clock.setTimeout(() => { if (this.phase === 'over') this.toLobby(); }, 25000);
  }

  step(dt, go) {
    const A = [...this.players.values()].filter(p => p.alive);
    for (const p of A) {
      if (!p.alive) continue;
      if (this.phase === 'over') break;
      p.pc -= dt; p.pt -= dt; p.stun -= dt;
      if (go && p.stun <= 0) {
        let { x, z } = p.q; const m = Math.hypot(x, z);
        if (m > 1) { x /= m; z /= m; }
        p.in = { x, z, pu: p.q.pu, ju: p.q.ju };
      } else p.in = { x: 0, z: 0 };
      p.q.pu = p.q.ju = false;

      const i = p.in, s0 = p.stun > 0 || !go, im = Math.hypot(i.x, i.z);
      if (!s0) {
        p.vx += i.x * 40 * dt * (p.gr ? 1 : .5); p.vz += i.z * 40 * dt * (p.gr ? 1 : .5);
        if (im > .1) p.yaw = Math.atan2(i.x, i.z);
        if (i.ju && p.gr) { p.vy = 9; p.gr = false; this.broadcast('action', { id: p.id, type: 'jump' }); }
        if (i.pu) this.punch(p, A);
      }
      const sp = Math.hypot(p.vx, p.vz), mx = 7.2;
      if (!s0 && sp > mx) { const k = 1 - Math.min(1, 6 * dt) * (1 - mx / sp); p.vx *= k; p.vz *= k; }
      if (p.gr) { const f = 1 / (1 + (p.stun > 0 ? 1.3 : im > .1 ? 1.5 : 14) * dt); p.vx *= f; p.vz *= f; }
      p.x += p.vx * dt; p.z += p.vz * dt;
      if (p.y < 1.4) for (const o of OB) {
        const dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz), r = o.r + .5;
        if (d < r && d > 0) {
          p.x = o.x + dx / d * r; p.z = o.z + dz / d * r;
          const vn = p.vx * dx / d + p.vz * dz / d;
          if (vn < 0) { p.vx -= vn * dx / d * 1.4; p.vz -= vn * dz / d * 1.4; }
        }
      }
      for (const q of A) {
        if (q === p || !q.alive) continue;
        const dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz);
        if (d < 1.1 && d > 0 && Math.abs(p.y - q.y) < 1.5) {
          const k = (1.1 - d) / 2; p.x += dx / d * k; p.z += dz / d * k; q.x -= dx / d * k; q.z -= dz / d * k;
        }
      }
      const inA = Math.abs(p.x) < H && Math.abs(p.z) < H;
      if (inA && p.y > -.3 && p.y + p.vy * dt <= 0 && p.vy <= 0) { p.y = 0; p.vy = 0; p.gr = true; }
      else { p.gr = false; p.vy -= 24 * dt; p.y += p.vy * dt; }
      if (p.y < -9) this.out(p);
    }
  }
}

module.exports = { RumbleRoom };
