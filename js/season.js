// League and cross-league data shared by the site and the weekly Power Rankings script (no page code here).
(function () {
  const { LEAGUES } = window.MGDX;

  const UNKNOWN_LEAGUE = { slug: '', name: 'Unknown', logo: 'assets/img/mgdx-shield.png?v=3', teams: [], theme: 'home' };
  // In 2023 a team on bye played the week's median score instead of another team.
  const MEDIAN_LEAGUE = { slug: '', name: 'Median', displayName: 'Median', logo: 'assets/img/mgdx-shield.png?v=3', teams: [], theme: 'home' };

  async function loadAllLeagues() {
    return Promise.all(LEAGUES.map(async (cfg) => Object.assign({}, await ESPN.getLeague(cfg),
      { slug: cfg.slug, logo: cfg.logo, art: cfg.art, displayName: cfg.name, theme: cfg.theme })));
  }

  // Sheet names are owner first names, sometimes shortened ("Jen" for Jennifer).
  function matchOwner(candidates, name) {
    const n = name.trim().toLowerCase();
    const exact = candidates.filter((c) => c.team.owner.toLowerCase() === n);
    if (exact.length === 1) return exact[0];
    const prefix = candidates.filter((c) => {
      const o = c.team.owner.toLowerCase();
      return o.startsWith(n) || n.startsWith(o);
    });
    return prefix.length === 1 ? prefix[0] : null;
  }

  function leagueByName(leagues, name) {
    const n = name.trim().toLowerCase();
    return leagues.find((l) => l.displayName.toLowerCase() === n || l.name.toLowerCase() === n) || null;
  }

  // Resolve every sheet pairing for one week to { league, team } on each side.
  // byeTeams: [{ league, team }] for that week, used for the "Bye Weeks" section.
  function resolveWeek(sections, leagues, byeTeams) {
    return sections.map((s) => {
      const lg = s.bye ? [null, null] : s.leagues.map((n) => leagueByName(leagues, n));
      const teamsOf = (ls) => ls.flatMap((l) => l.teams.map((team) => ({ league: l, team })));
      // An unrecognized header (typo) falls back to searching the leagues not already named.
      const pools = s.bye
        ? [byeTeams, byeTeams]
        : lg.map((l, i) => (l ? teamsOf([l]) : teamsOf(leagues.filter((x) => x !== lg[1 - i]))));
      const games = s.games.map(([a, b], gi) => [a, b].map((name, i) => {
        // A saved past season carries its official score and result for each side.
        const sheet = s.results ? { score: s.scores[gi][i], result: s.results[gi][i] } : null;
        if (s.median && i === 1) {
          return { league: MEDIAN_LEAGUE, team: { id: null, name: 'Weekly median', owner: 'Median', logo: '' }, missing: true, median: true, sheet };
        }
        const hit = matchOwner(pools[i], name);
        if (!hit) console.warn(`Cross-league: couldn't match "${name}"`);
        if (!hit) return { league: lg[i] || UNKNOWN_LEAGUE, team: { id: null, name, owner: name, logo: '' }, missing: true };
        return sheet ? Object.assign({}, hit, { sheet }) : hit;
      }));
      if (!s.bye) {
        lg.forEach((l, i) => {
          if (l) return;
          const found = games.map((g) => g[i]).find((x) => !x.missing);
          if (found) lg[i] = found.league;
        });
      }
      return { bye: s.bye, leagues: lg, names: s.leagues, games };
    });
  }

  // Overall record per team: ESPN in-league record + cross-league results from completed weeks.
  async function crossRecords(leagues, currentWeek) {
    const results = await Promise.all(leagues.map((l) => ESPN.getResults(l)));
    const scores = new Map();   // `${slug}:${teamId}:${week}` -> points
    const byes = new Map();     // week -> [{ league, team }]
    leagues.forEach((l, i) => {
      for (const [teamId, list] of results[i]) {
        for (const r of list) {
          scores.set(`${l.slug}:${teamId}:${r.week}`, r.pf);
          if (r.bye) {
            if (!byes.has(r.week)) byes.set(r.week, []);
            byes.get(r.week).push({ league: l, team: l.teamById.get(teamId) });
          }
        }
      }
    });
    const out = new Map();
    const rec = (k) => out.get(k) || out.set(k, { w: 0, l: 0, t: 0, games: [] }).get(k);
    const log = (k, week, res, pf, pa, opp) => {
      const r = rec(k);
      r[res === 'W' ? 'w' : res === 'L' ? 'l' : 't']++;
      r.games.push({ week, result: res, pf, pa, opp: opp.team, oppLeague: opp.league, cross: true });
    };
    const pastWeeks = SHEET.weeks.filter((w) => w < currentWeek);
    const sheets = await Promise.all(pastWeeks.map((w) => SHEET.getWeek(w)));
    pastWeeks.forEach((w, i) => {
      for (const sec of resolveWeek(sheets[i], leagues, byes.get(w) || [])) {
        for (const [a, b] of sec.games) {
          if ((a.missing && !a.median) || (b.missing && !b.median)) continue;
          const ka = `${a.league.slug}:${a.team.id}`, kb = `${b.league.slug}:${b.team.id}`;
          // Saved seasons use their official scores and results; a median side has no ESPN score of its own.
          const score = (x, k) => (x.sheet && x.sheet.score != null ? x.sheet.score : scores.get(`${k}:${w}`) || 0);
          const pa = score(a, ka), pb = score(b, kb);
          const ra = a.sheet ? a.sheet.result || (b.sheet.result === 'W' ? 'L' : 'W') : pa > pb ? 'W' : pb > pa ? 'L' : 'T';
          const rb = b.sheet && b.sheet.result ? b.sheet.result : ra === 'W' ? 'L' : ra === 'L' ? 'W' : 'T';
          if (!a.median) log(ka, w, ra, pa, pb, b);
          if (!b.median) log(kb, w, rb, pb, pa, a);
        }
      }
    });
    return { out, byes };
  }

  // All four leagues + cross-league results, shared by every league page (cached briefly).
  let overallCache = null;
  function overallRecords() {
    if (overallCache && Date.now() - overallCache.t < 60000) return overallCache.p;
    const p = (async () => {
      const leagues = await loadAllLeagues();
      const currentWeek = Math.max(...leagues.map((l) => l.currentWeek));
      return Object.assign({ leagues, currentWeek }, await crossRecords(leagues, currentWeek));
    })();
    overallCache = { t: Date.now(), p };
    p.catch(() => { overallCache = null; });
    return p;
  }

  // Every team's cross-league games for the whole season, played or not, from all the sheet's week tabs.
  async function crossSchedules() {
    const o = await overallRecords();
    const sheets = await Promise.all(SHEET.weeks.map((w) => SHEET.getWeek(w)));
    const byTeam = new Map();
    SHEET.weeks.forEach((week, i) => {
      resolveWeek(sheets[i], o.leagues, o.byes.get(week) || []).forEach((sec, si) => {
        sec.games.forEach(([a, b], gi) => {
          for (const [me, opp] of [[a, b], [b, a]]) {
            if (me.missing) continue;
            const key = `${me.league.slug}:${me.team.id}`;
            if (!byTeam.has(key)) byTeam.set(key, []);
            byTeam.get(key).push({ week, opp, game: `x${si}-${gi}`, bye: !!sec.bye });
          }
        });
      });
    });
    return { byTeam, out: o.out };
  }

  // Turn a league's records into overall records (in-league + cross-league) and re-rank:
  // overall win %, then PF. Keeps the in-league split on each team as inW/inL/inT.
  function applyOverall(league, cross) {
    for (const t of league.teams) {
      const c = cross.get(`${league.slug}:${t.id}`) || { w: 0, l: 0, t: 0, games: [] };
      Object.assign(t, {
        inW: t.wins, inL: t.losses, inT: t.ties || 0,
        xW: c.w, xL: c.l, xT: c.t, crossGames: c.games,
      });
      t.wins = t.inW + c.w; t.losses = t.inL + c.l; t.ties = t.inT + c.t;
      // PA counts every opponent; PF already counts each week's score once (byes included).
      t.crossPa = c.games.reduce((s, g) => s + g.pa, 0);
      t.pa += t.crossPa;
      const gp = t.wins + t.losses + t.ties;
      t.pct = gp ? (t.wins + t.ties / 2) / gp : 0;
    }
    league.teams.sort((a, b) => b.pct - a.pct || b.pf - a.pf);
    league.overall = true;
  }

  // ---------- this season's playoffs ----------
  const LAST_REGULAR_WEEK = 14;
  const PLAYOFF_ROUNDS = { round1: 15, round2: 16, cup: 17 };

  // Each league's order by overall record, then PF, counting regular-season weeks only.
  function playoffSeeds(entries) {
    const final = (r) => r.week <= LAST_REGULAR_WEEK && (r.bye || r.result);
    return LEAGUES.map((cfg) => {
      const teams = entries.filter((e) => e.league.slug === cfg.slug).map((e) => {
        const own = (e.results || []).filter(final);
        const games = own.filter((r) => r.result).concat((e.team.crossGames || []).filter(final));
        const wins = games.filter((g) => g.result === 'W').length + games.filter((g) => g.result === 'T').length / 2;
        return { ...e, pct: games.length ? wins / games.length : 0, seasonPf: own.reduce((sum, r) => sum + r.pf, 0), games: games.length };
      }).sort((a, b) => b.pct - a.pct || b.seasonPf - a.seasonPf);
      teams.forEach((t, i) => { t.seed = i + 1; });
      return { cfg, teams };
    });
  }

  // ESPN schedules no playoff games, so a team's score comes from its roster for that week.
  async function playoffScores(leagues, week) {
    const rosters = await Promise.all(leagues.map((l) => ESPN.getRosters(l, week)));
    const scores = new Map();
    leagues.forEach((l, i) => {
      for (const [id, { starters, bench }] of rosters[i].byTeam) {
        const points = (list) => list.reduce((sum, p) => sum + (p.id ? p.points : 0), 0);
        const open = starters.some((p) => p.id && (p.game.state === 'pre' || p.game.state === 'live'));
        // proj: ESPN's projected final, points so far plus projections for starters yet to play.
        const proj = starters.reduce((sum, p) => sum + (p.id ? (p.hasPlayed ? p.points : p.proj) : 0), 0);
        scores.set(`${l.slug}:${id}`, { score: points(starters), proj, bench: points(bench.filter((p) => p.slotId === 20)), open, started: starters.some((p) => p.points) });
      }
    });
    return scores;
  }

  // Chance each team finishes first in a "top score wins" game (low: last, for the Toilet Bowl), from ESPN's
  // projected finals. Each final varies around its projection by 2.2·√(points still to play), the same spread as
  // the matchup cards (ESPN.winProb). A fixed seed keeps the numbers steady between refreshes.
  function groupChances(group, scoreOf, low = false) {
    const rows = group.map((t) => {
      const s = scoreOf(t) || { score: 0, proj: 0 };
      const mean = Math.max(s.proj, s.score);
      return { mean, sd: 2.2 * Math.sqrt(Math.max(0, mean - s.score)) };
    });
    const firsts = rows.map(() => 0);
    let seed = 20261215;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; };
    const N = 20000;
    for (let n = 0; n < N; n++) {
      let best = -1;
      let bestV = 0;
      rows.forEach((r, i) => {
        const v = r.mean + r.sd * Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
        if (best < 0 || (low ? v < bestV : v > bestV)) { best = i; bestV = v; }
      });
      firsts[best]++;
    }
    return new Map(group.map((t, i) => [t, firsts[i] / N]));
  }

  // A finished game's teams in order of finish (null until it's final). low: the lower score first. An exact tie
  // goes to bench points, then the higher seed (low: fewer bench points, then the lower seed).
  function finishOrder(group, scoreOf, low = false) {
    if (group.some((t) => !t || !scoreOf(t) || scoreOf(t).open)) return null;
    const s = scoreOf;
    return group.slice().sort((a, b) => (low
      ? s(a).score - s(b).score || s(a).bench - s(b).bench || b.seed - a.seed || a.pct - b.pct || a.seasonPf - b.seasonPf
      : s(b).score - s(a).score || s(b).bench - s(a).bench || a.seed - b.seed || b.pct - a.pct || b.seasonPf - a.seasonPf));
  }

  // Every playoff game, by week: { key, cfg (its league; none in Week 17), title, note, teams, slots: labels for
  // teams not decided yet, low: the lower score is the one that moves on, order: its finish once final, place: the
  // best place it plays for }. byes: the top two seeds in Round 1.
  function playoffSlate(entries, scoreIn) {
    const { round1, round2, cup } = PLAYOFF_ROUNDS;
    const weeks = { [round1]: [], [round2]: [], [cup]: [] };
    const byes = [];
    const add = (week, g, list) => {
      const teams = list.map(([t]) => t).filter(Boolean);
      const order = teams.length === list.length ? finishOrder(teams, scoreIn(week), g.low) : null;
      weeks[week].push({ ...g, week, teams, slots: list.filter(([t]) => !t).map(([, label]) => label), order });
      return order;
    };
    const at = (order, i) => (order ? order[i] : null);
    const ends = playoffSeeds(entries).map(({ cfg, teams }) => {
      const [one, two, three, four, five, six, seven, eight, nine] = teams;
      const key = (k) => `${cfg.slug}:${k}`;
      byes.push({ cfg, t: one }, { cfg, t: two });
      const r1 = add(round1, { key: key('r1'), cfg, title: 'Round 1', note: 'top score moves on to the league final' }, [[three], [four], [five]]);
      const a = add(round1, { key: key('t1a'), cfg, title: 'Toilet Bowl Round 1', note: 'lower score sinks to the league final', low: true }, [[six], [nine]]);
      const b = add(round1, { key: key('t1b'), cfg, title: 'Toilet Bowl Round 1', note: 'lower score sinks to the league final', low: true }, [[seven], [eight]]);
      const r2 = add(round2, { key: key('r2'), cfg, title: `${cfg.name} Championship`, note: 'top score goes to the Champions Cup' }, [[one], [two], [at(r1, 0), 'Round 1 winner']]);
      const p4 = add(round2, { key: key('p4'), cfg, title: '4th Place', note: 'top score takes 4th' }, [[at(r1, 1), 'Round 1 non-advancer'], [at(r1, 2), 'Round 1 non-advancer']]);
      const p6 = add(round2, { key: key('p6'), cfg, title: '6th Place', note: 'top score takes 6th' }, [[at(a, 1), 'Winner of 6 vs. 9'], [at(b, 1), 'Winner of 7 vs. 8']]);
      const tf = add(round2, { key: key('tf'), cfg, title: 'Toilet Bowl league final', note: 'lower score goes to the Toilet Bowl', low: true }, [[at(a, 0), 'Loser of 6 vs. 9'], [at(b, 0), 'Loser of 7 vs. 8']]);
      return { cfg, r2, p4, p6, tf };
    });
    const final = (key, title, note, place, pick, label, low = false) => add(cup, { key, title, note, place, low }, ends.map((l) => [pick(l), `${l.cfg.name} ${label}`]));
    final('cup', 'Champions Cup', 'top score is the Grand Champion', 1, (l) => at(l.r2, 0), 'champion');
    final('p5', '5th Place Final', 'places go by score', 5, (l) => at(l.r2, 1), 'runner-up');
    final('p9', '9th Place Final', 'places go by score', 9, (l) => at(l.r2, 2), '3rd place');
    final('p13', '13th Place Final', 'places go by score', 13, (l) => at(l.p4, 0), '4th place');
    final('p17', '17th Place Final', 'places go by score', 17, (l) => at(l.p4, 1), '5th place');
    final('p21', '21st Place Final', 'places go by score', 21, (l) => at(l.p6, 0), '6th place');
    final('p25', '25th Place Final', 'places go by score', 25, (l) => at(l.p6, 1), '7th place');
    final('p29', '29th Place Final', 'places go by score', 29, (l) => at(l.tf, 1), '8th place');
    final('bowl', 'Toilet Bowl', 'lowest score is the Ultimate Loser', 33, (l) => at(l.tf, 0), 'loser', true);
    return { weeks, byes };
  }

  // A playoff game's card: "lab-rats:r1" is r1 on Lab Rats' Matchups tab, "cup" is on Cross-League.
  const playoffCardId = (key) => key.split(':').pop();
  function playoffMatchupHref(key, week) {
    const [slug, id] = key.split(':');
    return id ? `#/${slug}/matchups?week=${week}&game=${id}` : `#/cross-league?week=${week}&game=${key}`;
  }

  // One playoff week's games between decided teams, and every team's score and lineup that week, for the Weekly
  // Snapshot: { sides, games: [{ teams, order, link }], final }.
  async function playoffWeekGames(leagues, week) {
    const o = await overallRecords();
    const results = await Promise.all(o.leagues.map((l) => ESPN.getResults(l)));
    const entries = o.leagues.flatMap((l, i) => {
      const league = Object.assign({}, l, { teams: l.teams.map((t) => Object.assign({}, t)) }); // the cached ones are shared
      applyOverall(league, o.out);
      return league.teams.map((team) => ({ team, league, results: results[i].get(team.id) }));
    });
    const rounds = Object.values(PLAYOFF_ROUNDS).filter((w) => w <= week);
    const [rosters, ...byRound] = await Promise.all([
      Promise.all(leagues.map((l) => ESPN.getRosters(l, week))),
      ...rounds.map((w) => playoffScores(leagues, w)),
    ]);
    const key = (t) => `${t.league.slug}:${t.team.id}`;
    const scoreIn = (w) => (t) => (byRound[rounds.indexOf(w)] || new Map()).get(key(t)) || null;
    const scores = byRound[rounds.indexOf(week)];
    const sides = new Map();
    leagues.forEach((l, i) => {
      for (const team of l.teams) {
        const k = `${l.slug}:${team.id}`;
        const s = scores.get(k);
        if (s) sides.set(k, { team, league: l, score: s.score, proj: s.proj, lineup: rosters[i].byTeam.get(team.id) });
      }
    });
    const games = playoffSlate(entries, scoreIn).weeks[week].filter((g) => !g.slots.length).map((g) => ({
      teams: g.teams.map((t) => sides.get(key(t))),
      order: g.order && (g.low ? g.order.slice().reverse() : g.order).map((t) => sides.get(key(t))), // top score first
      link: playoffMatchupHref(g.key, week),
    }));
    return { sides: [...sides.values()], games, final: [...scores.values()].every((s) => !s.open) };
  }

  window.SEASON_DATA = {
    loadAllLeagues, resolveWeek, overallRecords, crossSchedules, applyOverall,
    LAST_REGULAR_WEEK, PLAYOFF_ROUNDS, playoffSeeds, playoffScores, groupChances, finishOrder, playoffSlate, playoffCardId, playoffMatchupHref, playoffWeekGames,
  };
})();
