import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

try { process.loadEnvFile(); } catch {} // .env locally; Render sets env itself
const { DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!DATABASE_URL || !JWT_SECRET) throw new Error('Set DATABASE_URL and JWT_SECRET');

const db = new pg.Pool({ connectionString: DATABASE_URL });
db.on('error', (e) => console.error('db', e.message));

const app = express();
app.use(express.json());
app.use(express.static('public'));
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// ---------- database ----------
await db.query(`
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin'))
  );
  CREATE TABLE IF NOT EXISTS balls (
    seq INTEGER PRIMARY KEY,
    data JSONB NOT NULL
  );
`);

if (ADMIN_EMAIL && ADMIN_PASSWORD) {
  await db.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,'Admin','admin')
     ON CONFLICT (email) DO NOTHING`,
    [ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(ADMIN_PASSWORD, 10)]);
}

const ballsAfter = async (since) => {
  const { rows } = await db.query(
    'SELECT data FROM balls WHERE seq > $1 ORDER BY seq', [since]);
  return rows.map((r) => r.data);
};

// ---------- simulator ----------
// continue from the last saved ball after a restart
let state = { seq: 0, innings: 1, runs: 0, wickets: 0, legalBalls: 0 };
const last = (await db.query('SELECT data FROM balls ORDER BY seq DESC LIMIT 1')).rows[0]?.data;
if (last) {
  const [o, b] = last.score.overs.split('.').map(Number);
  state = { seq: last.seq, innings: last.innings, runs: last.score.runs,
    wickets: last.score.wickets, legalBalls: o * 6 + b };
}

// WD = wide, NB = no-ball: 1 run, not a legal ball
const OUTCOMES = [0, 0, 0, 1, 1, 1, 1, 2, 2, 4, 4, 6, 'W', 'WD', 'NB'];

async function bowl() {
  const next = { ...state };
  if (next.legalBalls >= 120 || next.wickets >= 10) {
    Object.assign(next, { innings: next.innings + 1, runs: 0, wickets: 0, legalBalls: 0 });
  }
  const result = OUTCOMES[Math.floor(Math.random() * OUTCOMES.length)];
  const over = Math.floor(next.legalBalls / 6) + 1;
  const legal = result !== 'WD' && result !== 'NB';
  const runs = typeof result === 'number' ? result : legal ? 0 : 1;
  next.seq++;
  next.runs += runs;
  if (result === 'W') next.wickets++;
  if (legal) next.legalBalls++;

  const n = next.legalBalls;
  const event = {
    type: 'ball', seq: next.seq, matchId: 'demo', innings: next.innings, over, result, runs,
    score: { runs: next.runs, wickets: next.wickets, overs: `${Math.floor(n / 6)}.${n % 6}`,
      runRate: n ? +((next.runs * 6) / n).toFixed(2) : 0 },
  };

  // save first, then send
  await db.query('INSERT INTO balls (seq, data) VALUES ($1,$2)', [event.seq, event]);
  state = next;
  // free database space is small, so drop very old balls
  if (event.seq % 1000 === 0) {
    await db.query('DELETE FROM balls WHERE seq <= $1', [event.seq - 50000]);
  }

  for (const ws of wss.clients) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (ws.queue) ws.queue.push(event); // still replaying
    else ws.send(JSON.stringify(event));
  }
  return event;
}

// one ball at a time (timer and admin can't collide)
let chain = Promise.resolve();
const nextBall = () => {
  const p = chain.then(bowl);
  chain = p.catch((e) => console.error('ball', e.message));
  return p;
};
setInterval(() => nextBall().catch(() => {}), 2500);

// ---------- websocket: missed balls first, then live ----------
wss.on('connection', async (ws, req) => {
  const params = new URL(req.url, 'http://x').searchParams;
  if (params.get('matchId') !== 'demo') return ws.close();
  ws.queue = [];
  try {
    let sent = Number(params.get('since')) || 0;
    for (const b of await ballsAfter(sent)) { ws.send(JSON.stringify(b)); sent = b.seq; }
    for (const b of ws.queue) if (b.seq > sent) ws.send(JSON.stringify(b));
    ws.queue = null;
  } catch {
    ws.close(); // client reconnects with its last seq
  }
});

// ---------- auth ----------
const session = (u) => ({
  token: jwt.sign({ id: u.id, role: u.role }, JWT_SECRET, { expiresIn: '7d' }),
  user: { id: u.id, email: u.email, name: u.name, role: u.role },
});

const auth = (role) => (req, res, next) => {
  try {
    req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'login required' });
  }
  if (role && req.user.role !== role) return res.status(403).json({ error: 'not allowed' });
  next();
};

app.post('/api/auth/signup', async (req, res) => {
  const { email, password, name } = req.body || {};
  if (![email, password, name].every((v) => typeof v === 'string' && v.trim())
      || !email.includes('@') || password.length < 6) {
    return res.status(400).json({ error: 'valid email, name and 6+ char password required' });
  }
  try {
    const { rows } = await db.query(
      'INSERT INTO users (email, password_hash, name) VALUES ($1,$2,$3) RETURNING *',
      [email.trim().toLowerCase(), await bcrypt.hash(password, 10), name.trim()]);
    res.status(201).json(session(rows[0]));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'email already used' });
    throw e;
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  const { rows } = await db.query('SELECT * FROM users WHERE email = $1',
    [String(email).trim().toLowerCase()]);
  if (!rows[0] || !(await bcrypt.compare(String(password), rows[0].password_hash))) {
    return res.status(401).json({ error: 'wrong email or password' });
  }
  res.json(session(rows[0]));
});

// ---------- matches ----------
const demoOnly = (req, res, next) =>
  req.params.id === 'demo' ? next() : res.status(404).json({ error: 'not found' });

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.get('/api/matches', (req, res) =>
  res.json({ matches: [{ id: 'demo', status: 'live', lastSeq: state.seq }] }));
app.get('/api/matches/:id/balls', demoOnly, async (req, res) =>
  res.json({ balls: await ballsAfter(Number(req.query.since) || 0) }));
app.post('/api/matches/:id/simulate', demoOnly, auth('admin'), async (req, res) =>
  res.json({ ball: await nextBall() }));

server.listen(process.env.PORT || 3000, () => console.log('running'));
