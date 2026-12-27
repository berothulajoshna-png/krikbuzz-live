# Architecture
```mermaid
flowchart LR
  B[Browser] -- REST --> S[Node: Express]
  B <-- WebSocket /ws --> S
  Sim[Ball simulator] --> S
  S --> P[(Postgres on Neon)]
  S --> G[Gemini]
```

## Data model
- users(id, email, password_hash, name, role)
- balls(seq PK, data JSONB)
- predictions(user_id, innings, over_no, bucket, points), one per fan per over
- chat(id, user_id, name, text, created_at)

## Key decisions
- A ball is saved first, then broadcast
- Reconnect: client sends last seq; server replays from Postgres while queueing live balls, then flushes the queue without duplicates
- Bowling and predictions run in one queue, so nobody can predict an over that has started
- Ask the match: the LLM only picks the intent; code computes every number, unknown questions are refused
- Commentary never blocks the feed; lines with digits are rejected
- Moderation: word list first, then LLM; if the LLM is down only the word list applies

## Trade-offs
- Plain HTML and one Node server: fast to build, limited structure
- JSONB balls: simple, but stats are computed in code

## What breaks first at 100,000 fans
One Node process holding every socket, then replay queries when many reconnect at once.
Fix: several WebSocket instances with Redis pub/sub, one separate simulator, and an in-memory cache of recent balls.
