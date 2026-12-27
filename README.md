# Krikbuzz Live
Real-time cricket match centre with AI. Live: https://krikbuzz-live-wzzi.onrender.com

## Setup
1. `npm install`
2. Copy `.env.example` to `.env` and fill it
3. `npm start`, then open http://localhost:3000
4. Tests: `npm test` (add `BASE_URL=http://localhost:3000` for contract tests)

## Test logins
| Role | Email | Password |
| --- | --- | --- |
| fan | fan@krikbuzz.test | fan12345 |
| admin | admin@krikbuzz.test | KrikAdmin#2026 |

## Feature status
- Done: auth with fan/admin roles, sequenced live feed, reconnect replay, predictions, leaderboard, chat with rate limit and moderation, AI commentary, Ask the match
- Not done: Redis scaling (G1), innings summary (G2)
- Bonus: voice "Ask the match" (Chrome or Edge, microphone needed)

## Known limits
- Free AI quota: AI commentary is generated once per over while someone watches; a template line shows first
- The simulator pauses after 10 minutes with no visitors and resumes on the next one (free database limit)
- The last 5000 balls are kept
- Rate limits are in memory (single instance)

## AI usage log
- Claude: wrote most of the server, web page, tests and docs; helped debug deployment
- Me: set up GitHub, Codespaces, Neon and Render, ran, deployed and tested the app
- Gemini: commentary, question classification and chat moderation inside the app
