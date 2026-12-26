import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';

const app = express();
app.use(express.json());
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

let seq = 0;
const balls = []; // TODO: store in Postgres
let innings = 0;
let score;

function newInnings() {
  innings++;
  score = { runs: 0, wickets: 0, legalBalls: 0 };
}
newInnings();

// WD = wide, NB = no-ball: 1 run, not a legal ball
const OUTCOMES = [0, 0, 0, 1, 1, 1, 1, 2, 2, 4, 4, 6, 'W', 'WD', 'NB'];

function bowl() {
  if (score.legalBalls >= 120 || score.wickets >= 10) newInnings();
  const result = OUTCOMES[Math.floor(Math.random() * OUTCOMES.length)];
  const over = Math.floor(score.legalBalls / 6) + 1; // 1 to 20
  const legal = result !== 'WD' && result !== 'NB';
  const runs = typeof result === 'number' ? result : legal ? 0 : 1;

  score.runs += runs;
  if (result === 'W') score.wickets++;
  if (legal) score.legalBalls++;

  const { legalBalls } = score;
  const event = {
    type: 'ball',
    seq: ++seq,
    matchId: 'demo',
    innings,
    over,
    result,
    runs,
    score: {
      runs: score.runs,
      wickets: score.wickets,
      overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
      runRate: legalBalls ? +((score.runs * 6) / legalBalls).toFixed(2) : 0,
    },
  };
  balls.push(event);

  const msg = JSON.stringify(event);
  for (const ws of wss.clients) {
    if (ws.readyState === WebSocket.OPEN && ws.matchId === 'demo') ws.send(msg);
  }
}
setInterval(bowl, 2500);

const ballsAfter = (since) => balls.filter((b) => b.seq > since);

// missed balls go first, then live ones
wss.on('connection', (ws, req) => {
  const params = new URL(req.url, 'http://x').searchParams;
  ws.matchId = params.get('matchId');
  if (ws.matchId !== 'demo') return ws.close();
  for (const b of ballsAfter(Number(params.get('since')) || 0)) {
    ws.send(JSON.stringify(b));
  }
});

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.get('/api/matches', (req, res) =>
  res.json({ matches: [{ id: 'demo', status: 'live' }] }));
app.get('/api/matches/:id/balls', (req, res) => {
  if (req.params.id !== 'demo') return res.status(404).json({ error: 'not found' });
  res.json({ balls: ballsAfter(Number(req.query.since) || 0) });
});

server.listen(process.env.PORT || 3000, () => console.log('running'));
