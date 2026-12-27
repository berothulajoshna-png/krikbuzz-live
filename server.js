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
  CREATE TABLE IF NOT EXISTS predictions (
    user_id INTEGER NOT NULL REFERENCES users(id),
    innings INTEGER NOT NULL,
    over_no INTEGER NOT NULL,
    bucket INTEGER NOT NULL,
    points INTEGER,
    PRIMARY KEY (user_id, innings, over_no)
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
let state = { seq: 0, innings: 1, runs: 0, wickets: 0, legalBalls: 0, over: 0, overRuns: 0 };
const last = (await db.query('SELECT data FROM balls ORDER BY seq DESC LIMIT 1')).rows[0]?.data;
if (last) {
  const [o, b] = last.score.overs.split('.').map(Number);
  state = { seq: last.seq, innings: last.innings, runs: last.score.runs,
    wickets: last.score.wickets, legalBalls: o * 6 + b, over: last.over, overRuns: 0 };
  const { rows } = await db.query(
    `SELECT COALESCE(SUM((data->>'runs')::int), 0) AS runs FROM balls
     WHERE (data->>'innings')::int = $1 AND (data->>'over')::int = $2`,
    [last.innings, last.over]);
  state.overRuns = Number(rows[0].runs);
}

const inningsOver = (s) => s.legalBalls >= 120 || s.wickets >= 10;
// the first over that has not started yet: the only one open for predictions
const nextOver = (s) => inningsOver(s)
  ? { innings: s.innings + 1, over: 1 }
  : { innings: s.innings, over: s.over + 1 };

const BUCKETS = ['0-5', '6-10', '11+'];

// 10 points for the right bucket, 3 for the one next to it
async function scoreOver(innings, over, runs) {
  const actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
  await db.query(
    `UPDATE predictions SET points = CASE
       WHEN bucket = $3::int THEN 10
       WHEN ABS(bucket - $3::int) = 1 THEN 3
       ELSE 0 END
     WHERE innings = $1 AND over_no = $2 AND points IS NULL`,
    [innings, over, actual]);
}

// WD = wide, NB = no-ball: 1 run, not a legal ball
const OUTCOMES = [0, 0, 0, 1, 1, 1, 1, 2, 2, 4, 4, 6, 'W', 'WD', 'NB'];

async function bowl() {
  const next = { ...state };
  if (inningsOver(next)) {
    Object.assign(next, { innings: next.innings + 1, runs: 0, wickets: 0, legalBalls: 0, over: 0 });
  }
  const result = OUTCOMES[Math.floor(Math.random() * OUTCOMES.length)];
  const over = Math.floor(next.legalBalls / 6) + 1;
  const legal = result !== 'WD' && result !== 'NB';
  const runs = typeof result === 'number' ? result : legal ? 0 : 1;
  next.seq++;
  next.runs += runs;
  next.overRuns = (over === next.over ? next.overRuns : 0) + runs;
  next.over = over;
  if (result === 'W') next.wickets++;
  if (legal) next.legalBalls++;

  const n = next.legalBalls;
  const event = {
    type: 'ball', seq: next.seq, matchId: 'demo', innings: next.innings, over, result, runs,
    score: { runs: next.runs, wickets: next.wickets, overs: `${Math.floor(n / 6)}.${n % 6}`,
      runRate: n ? +((next.runs * 6) / n).toFixed(2) : 0 },
  };

  event.next = nextOver(next);

  // save first, then send
  await db.query('INSERT INTO balls (seq, data) VALUES ($1,$2)', [event.seq, event]);
  state = next;
  if ((legal && n % 6 === 0) || inningsOver(next)) {
    await scoreOver(next.innings, over, next.overRuns)
      .catch((e) => console.error('scoring', e.message));
  }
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

// one job at a time, so a prediction can't slip in while its over is starting
let chain = Promise.resolve();
const inTurn = (job) => {
  const p = chain.then(job);
  chain = p.catch((e) => console.error('job', e.message));
  return p;
};
const nextBall = () => inTurn(bowl);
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
  res.json({ matches: [{ id: 'demo', status: 'live', lastSeq: state.seq, next: nextOver(state) }] }));
app.get('/api/matches/:id/balls', demoOnly, async (req, res) =>
  res.json({ balls: await ballsAfter(Number(req.query.since) || 0) }));
app.post('/api/matches/:id/simulate', demoOnly, auth('admin'), async (req, res) =>
  res.json({ ball: await nextBall() }));

// ---------- predictions ----------
app.post('/api/matches/:id/predictions', demoOnly, auth(), async (req, res) => {
  const { innings, over, bucket } = req.body || {};
  const choice = BUCKETS.indexOf(bucket);
  if (!Number.isInteger(innings) || !Number.isInteger(over) || choice < 0) {
    return res.status(400).json({ error: 'innings, over and bucket (0-5, 6-10, 11+) required' });
  }
  const [status, body] = await inTurn(async () => {
    const open = nextOver(state);
    if (innings !== open.innings || over !== open.over) {
      return [409, { error: `locked: only innings ${open.innings} over ${open.over} is open` }];
    }
    const { rows } = await db.query(
      `INSERT INTO predictions (user_id, innings, over_no, bucket) VALUES ($1,$2,$3,$4)
       ON CONFLICT DO NOTHING RETURNING user_id`, [req.user.id, innings, over, choice]);
    return rows.length
      ? [201, { prediction: { innings, over, bucket } }]
      : [409, { error: 'you already predicted this over' }];
  });
  res.status(status).json(body);
});

app.get('/api/matches/:id/leaderboard', demoOnly, async (req, res) => {
  const { rows } = await db.query(
    `SELECT u.name, COALESCE(SUM(p.points), 0) AS points
     FROM predictions p JOIN users u ON u.id = p.user_id
     GROUP BY u.id, u.name ORDER BY points DESC, u.id LIMIT 20`);
  res.json({ leaderboard: rows.map((r, i) => ({ rank: i + 1, name: r.name, points: Number(r.points) })) });
});

server.listen(process.env.PORT || 3000, () => console.log('running'));