// pure cricket rules, unit tested
export const inningsOver = (s) => s.legalBalls >= 120 || s.wickets >= 10;

// the first over that has not started yet: the only one open for predictions
export const nextOver = (s) => inningsOver(s)
  ? { innings: s.innings + 1, over: 1 }
  : { innings: s.innings, over: s.over + 1 };

export const guessIntent = (q) =>
  /top ?scor|most runs|highest scor/i.test(q) ? 'top_scorer'
    : /most wickets|best bowler|top bowler/i.test(q) ? 'top_bowler'
      : /how many (fours|4s)/i.test(q) ? 'fours'
        : /how many (sixes|6s)/i.test(q) ? 'sixes'
          : /score|run ?rate|how many (runs|wickets|overs)/i.test(q) ? 'score' : 'unknown';
