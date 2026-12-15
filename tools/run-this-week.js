#!/usr/bin/env node
// Saves the This Week cards for every finished week to data/this-week.json, so past weeks open without
// pulling rosters from ESPN, plus each team's season lineup totals for the report card grades on Luck Index.
// Safe to run as often as you like: it only rewrites the file when something changed, such as a stat
// correction. A week that isn't final on ESPN yet is left out, and the tab pulls it live.
//
//   node tools/run-this-week.js
const fs = require('fs');
const path = require('path');
require('./fetch-retry');
const { loadSite } = require('./load-site');

const { MGDX, SEASON_DATA, THIS_WEEK, dataDir } = loadSite(['js/espn.js', 'js/sheet.js', 'js/season.js', 'js/this-week.js']);
const OUTPUT = path.join(dataDir, 'this-week.json');

const two = (n) => Math.round(n * 100) / 100;
const ref = (side) => [`${side.league.slug}:${side.team.id}`, two(side.score)];
const game = (g) => (g ? { high: ref(g.high), low: ref(g.low), link: g.link, margin: two(g.margin), gap: two(g.gap),
  ...(g.chance != null ? { chance: Math.round(g.chance * 10000) / 10000 } : {}) } : null); // chance: playoff games only
const sweep = (x) => (x ? { team: ref(x.side), games: x.games.map((g) => ({ opp: ref(g.opp), link: g.link })) } : null);
const move = (m) => [ref(m.side)[0], m.from, m.to];
const streak = (x) => [ref(x.side)[0], x.length];
const manager = (m) => [ref(m.side)[0], two(m.actual), two(m.potential)];
const vsProj = (x) => [ref(x.side)[0], two(x.score), two(x.pre)];

async function main() {
  const leagues = await SEASON_DATA.loadAllLeagues();
  const currentWeek = Math.max(...leagues.map((l) => l.currentWeek));
  const teams = {};
  for (const l of leagues) {
    for (const t of l.teams) teams[`${l.slug}:${t.id}`] = { name: t.name, owner: t.owner, logo: t.logo };
  }

  const weeks = {};
  const lineups = {};
  let standing = {};
  for (let week = 1; week < currentWeek; week++) {
    const data = await THIS_WEEK.thisWeekGames(leagues, week);
    if (!data.crossOk) throw new Error(`Couldn't read the cross-league games for week ${week}.`);
    if (!data.final) {
      console.log(`Week ${week} isn't final on ESPN yet. Leaving it out.`);
      standing = null;
      continue;
    }
    for (const side of data.sides) {
      const key = `${side.league.slug}:${side.team.id}`;
      const totals = (lineups[key] = lineups[key] || [0, 0]);
      totals[0] += THIS_WEEK.startedPoints(side.lineup);
      totals[1] += THIS_WEEK.potentialPoints(side.lineup, side.league.slotCounts);
    }
    const a = THIS_WEEK.thisWeekAwards(data, false, standing);
    standing = a.standing;
    weeks[week] = {
      scores: a.scores.map(ref),
      closest: game(a.closest),
      blowout: game(a.blowout),
      upset: game(a.upset),
      badBeat: game(a.badBeat),
      luckyWin: game(a.luckyWin),
      lowest: a.lowest.map(ref),
      lostBoth: sweep(a.lostBoth),
      wonBoth: sweep(a.wonBoth),
      managers: a.managers.map(manager),
      bottomManagers: a.bottomManagers.map(manager),
      over: a.over.map(vsProj),
      under: a.under.map(vsProj),
      movers: a.movers && { up: a.movers.up.map(move), down: a.movers.down.map(move) },
      streaks: a.streaks && { hot: a.streaks.hot.map(streak), cold: a.streaks.cold.map(streak) },
      standing,
    };
  }

  for (const totals of Object.values(lineups)) totals.forEach((v, i) => { totals[i] = two(v); });
  const json = `${JSON.stringify({ season: MGDX.SEASON, teams, weeks, lineups })}\n`;
  const existing = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : '';
  if (json === existing) {
    console.log('This Week results haven\'t changed. Nothing to do.');
    return;
  }
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, json);
  console.log(`Saved ${Object.keys(weeks).length} weeks (${Math.round(json.length / 1024)} KB).`);
}

main().catch((err) => {
  // Leave the last good file in place; the tab pulls anything missing live.
  console.error(err);
  process.exit(1);
});
