const express = require('express'), http = require('http'), path = require('path');
const { WebSocketServer } = require('ws');
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const srv = http.createServer(app), wss = new WebSocketServer({ server: srv });

const LV = [1, 3, 6, 9, 12, 24], ORD = [3, 2, 12, 11, 10, 1, 7, 6, 5, 4];
const nm = (s, i) => (s.seats[i] ? s.seats[i].n : '—');
const tname = (s, t) => nm(s, t) + ' y ' + nm(s, t + 2);
const str = (s, c) => c.s == 0 && c.n == 11 ? 1000 : c.s == s.m.s ? 110 - ORD.indexOf(c.n) : (s.trick.length && c.s == s.trick[0].c.s ? c.n + 20 : c.n);
const arr = (s, c) => c.s == s.m.s && !(c.s == 0 && c.n == 11);
const fresh = () => ({ phase: 'lobby', seats: [null, null, null, null], score: [0, 0], mano: 0, msg: '' });

function deal(s) {
  const d = [];
  for (let a = 0; a < 4; a++) for (const n of [1, 2, 3, 4, 5, 6, 7, 10, 11, 12]) d.push({ s: a, n });
  for (let i = 39; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
  s.hands = [0, 1, 2, 3].map(i => d.slice(i * 3, i * 3 + 3));
  s.m = d[12]; s.w = [0, 0]; s.tn = 0; s.trick = []; s.stake = 0; s.pend = null; s.lr = null;
  s.turn = s.leader = s.mano; s.phase = 'play';
}
function legal(s, seat, c) {
  if (!s.trick.length || s.tn > 1) return true;
  const l = s.trick[0].c;
  if (!arr(s, l) && !(l.s == 0 && l.n == 11)) return true;
  return arr(s, c) || !s.hands[seat].some(x => arr(s, x));
}
function pts(s, t, p) { s.score[t] += p; if (s.score[t] >= 24) s.phase = 'over'; }
function play(s, seat, i) {
  const c = s.hands[seat].splice(i, 1)[0];
  s.trick.push({ seat, c });
  if (s.trick.length < 4) { s.turn = (seat + 1) % 4; return; }
  let b = s.trick[0];
  for (const x of s.trick) if (str(s, x.c) > str(s, b.c)) b = x;
  const tm = b.seat % 2;
  s.w[tm]++; s.trick = []; s.tn++;
  if (s.w[tm] >= 2) {
    const p = LV[s.stake];
    s.msg = tname(s, tm) + ' ganan la mano (+' + p + ')';
    pts(s, tm, p);
    if (s.phase != 'over') { s.mano = (s.mano + 1) % 4; deal(s); }
  } else { s.msg = nm(s, b.seat) + ' gana la baza'; s.turn = s.leader = b.seat; }
}
function refuse(s) {
  const p = s.pend, pt = LV[s.stake];
  s.msg = tname(s, p.by) + ' ganan ' + pt + ' (no querido)';
  pts(s, p.by, pt);
  if (s.phase != 'over') { s.mano = (s.mano + 1) % 4; deal(s); }
}

function handle(s, id, m) {
  const my = s.seats.findIndex(x => x && x.id == id), mt = my % 2, i = m.i | 0;
  switch (m.t) {
    case 'sit': {
      if (s.phase != 'lobby' || my >= 0 || i < 0 || i > 3 || s.seats[i]) return;
      s.seats[i] = { id, n: String(m.n || 'Jugador').trim().slice(0, 14) || 'Jugador' }; return;
    }
    case 'leave': if (s.phase == 'lobby' && my >= 0) s.seats[my] = null; return;
    case 'start': if (s.phase == 'lobby' && s.seats.every(x => x)) { s.score = [0, 0]; s.mano = 0; s.msg = ''; deal(s); } return;
    case 'again': if (s.phase == 'over' && my >= 0) { s.score = [0, 0]; s.mano = (s.mano + 1) % 4; s.msg = ''; deal(s); } return;
  }
  if (my < 0 || s.phase != 'play') return;
  if (m.t == 'play') { if (s.turn == my && !s.pend && s.hands[my][i] && legal(s, my, s.hands[my][i])) play(s, my, i); }
  else if (m.t == 'send') { if (s.turn == my && !s.pend && s.stake < 5 && s.lr !== mt) { s.pend = { by: mt, to: s.stake + 1, seat: my }; s.msg = nm(s, my) + ' envía a ' + LV[s.stake + 1]; } }
  else if (s.pend && s.pend.by != mt) {
    if (m.t == 'q') { s.stake = s.pend.to; s.lr = s.pend.by; s.pend = null; s.msg = 'Querido'; }
    else if (m.t == 'n') refuse(s);
    else if (m.t == 'r' && s.pend.to < 5) { s.stake = s.pend.to; s.lr = s.pend.by; s.pend = { by: mt, to: s.stake + 1, seat: my }; s.msg = nm(s, my) + ' reenvía a ' + LV[s.stake + 1]; }
  }
}

// Cada jugador solo recibe su mano y la de su compañero.
function view(s, id) {
  const me = s.seats.findIndex(x => x && x.id == id);
  return {
    ...s, me,
    seats: s.seats.map(x => x && { n: x.n }),
    hands: s.hands ? s.hands.map((h, i) => (me >= 0 && (i == me || i == (me + 2) % 4)) ? h : h.map(() => null)) : undefined
  };
}
const rooms = {};
const getRoom = c => rooms[c] || (rooms[c] = { s: fresh(), cl: new Set() });
const bcast = r => { for (const w of r.cl) if (w.readyState == 1) w.send(JSON.stringify(view(r.s, w.rid))); };

wss.on('connection', (w, rq) => {
  const u = new URL(rq.url, 'http://x');
  w.rid = (u.searchParams.get('id') || '').slice(0, 40);
  const r = getRoom((u.searchParams.get('sala') || 'mesa1').slice(0, 30));
  r.cl.add(w);
  w.send(JSON.stringify(view(r.s, w.rid)));
  w.on('message', d => { let m; try { m = JSON.parse(d); } catch (e) { return; } handle(r.s, w.rid, m); bcast(r); });
  w.on('close', () => r.cl.delete(w));
});
setInterval(() => { for (const w of wss.clients) if (w.readyState == 1) w.ping(); }, 30000);
srv.listen(process.env.PORT || 3000, () => console.log('Rentoy escuchando'));
