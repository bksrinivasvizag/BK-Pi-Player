// The Timeline: what plays when. Worked out from the queue, the song playing, the waits, the folders, the entries with a
// set time and the schedules (Coming up) — the BK Audio Player's buildTimeline, run on the Pi so every page shows the same.
// buildTimeline(P) → { now, until, items, notes, playing } (items: the rows, with the queue entry each one is for);
// timelineJson(P, data) → the page's answer (rows with entry ids, the header, the notes).
const { fmtTime } = require('./util');
const { isFolderEntry, TL_EST, TL_HOURS } = require('./timing');
const { MIN: GAP_MIN } = require('./gap-fill');

// how long a schedule's songs play (its end time, if it has one, stops them). s.list: [{ k: the song's path, secs?, skipped? }]
function schedLen(P, s) {
  if (s.timed) return { secs: s.len.secs === Infinity ? 3600 : s.len.secs, est: !!s.len.est };
  if (s.finish && s.secs > 0) return { secs: s.secs, est: false };          // (“ends at”: its start was worked out from this)
  let secs = 0, est = false, live = false;
  const songs = Array.isArray(s.list) ? s.list.filter(x => !x.skipped) : null;
  if (songs && songs.length) {
    for (const x of songs) {
      if (/\/live\b|youtube\.com\/@/i.test(String(x.k || ''))) live = true;       // (a YouTube live: plays until its end time)
      else if (x.secs > 0) secs += x.secs; else { secs += TL_EST; est = true; }
    }
  } else { secs = (s.count || 1) * TL_EST; est = true; }
  if (s.until) {
    const [h, m] = s.until.split(':').map(Number), d = new Date(s.at);
    let end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();
    if (end <= s.at) end += 86400000;
    const span = (end - s.at) / 1000;
    if (live || span < secs) { secs = span; est = false; }
  } else if (live) { secs += TL_EST; est = true; }
  return { secs, est };
}
function schedWords(s) {
  const n = s.count || (s.songs || []).length || 1;
  const names = (s.songs || []).slice(0, 3).join(' · ') + ((s.songs || []).length > 3 ? ` + ${(s.songs || []).length - 3} more` : '');
  return `${n} song${n === 1 ? '' : 's'}${names ? ': ' + names : ''}`;
}
// “ends at”: “ · ends 07:00 · starts 06:55:00” (else nothing)
const finWords = (P, s) => (s.finish ? ` · ends ${P.hmShow(s.time)} · starts ${P.clockFmt(s.at, true)}` : '');
// “when its time comes: after the playing song” (soft: -1, or the minutes it waits at most)
const softWords = (s) => (s.soft ? ` · after the song playing then${s.soft > 0 ? ` (${s.soft} min later at most)` : ''}` : '');
// …the latest it starts (ms; Infinity: however long the song is)
const softLimit = (s) => (s.softUntil !== undefined ? s.softUntil || Infinity : s.soft > 0 ? s.at + s.soft * 60000 : Infinity);

function buildTimeline(P, { hours = TL_HOURS, now = Date.now(), sched } = {}) {
  const S = P.S, until = now + hours * 3600000;
  const out = [], notes = [];
  const waiting = P.gapUntil > now;                    // (silence between songs: the next one starts at its end)
  const playing = P.playing || (P.loading && P.wantPlay) || waiting;
  const tlSched = (sched || P.schedAhead(hours)).filter(s => s && s.at);
  const sch = tlSched.filter(s => !s.skipped && !s.allSkipped && s.at > now - 30000 && s.at < until).sort((a, b) => a.at - b.at);
  const mainS = sch.filter(s => s.main !== false && !s.card);
  // (schedules waiting right now for the playing song to end — they are not in Coming up any more)
  for (const h of P.softList || []) {
    mainS.push({ at: h.since, name: h.title, time: h.label, soft: +h.item.soft, softUntil: h.until, waiting: true, after: h.item.after || 'resume', main: true,
      count: h.tracks.length, songs: h.tracks.map(x => x.name || ''), list: h.tracks.map(x => ({ k: x.path || '', secs: P.dur(x) || 0 })),
      ...(h.endAt ? { until: new Date(h.endAt).toTimeString().slice(0, 5) } : {}) });
  }
  for (const x of S.queue) if (x.playAt && x.playAt < until && !x.ff) mainS.push({ at: Math.max(x.playAt, now), name: x.name, after: 'next', timed: x,
    // (set to END at a time: as long as it plays by the clock — its start was worked out from that; the music fades out before it)
    len: isFolderEntry(x) ? P.tlFolderLen(x) : x.endAt && P.endSecs(x) ? { secs: P.endSecs(x) } : P.tlLen(x), ...(x.endAt ? { pre: P.fadeNow() } : {}) });
  mainS.sort((a, b) => a.at - b.at);
  for (const s of sch.filter(s => s.main === false || s.card)) {
    const L = schedLen(P, s);
    out.push({ kind: 'side', at: s.at, end: s.at + L.secs * 1000, est: L.est, name: s.name || 'Scheduled songs', sub: `${schedWords(s)}${finWords(P, s)} — on ${s.card || 'another sound card'}, alongside the music`, s });
  }
  for (const s of tlSched.filter(s => s.skipped && s.at > now && s.at < until)) out.push({ kind: 'skip', at: s.at, end: s.at, name: s.name || 'Schedule', sub: 'skipped this time (Coming up › Skip)', s });
  let si = 0, t = now;
  // an entry with a set time that is the current one but does not play: it is still to come — silence until its time, below
  const c0 = !playing && P.queueEnded ? null : S.queue[S.current];
  let toCome = c0 && c0.playAt && (!playing || P.gapWall === c0) ? c0 : null;
  if (waiting && P.gapWall && (!toCome || S.shuffle)) { out.push({ kind: 'wait', wall: P.gapWall, at: now, end: P.gapUntil, name: `Silence — until “${P.gapWall.name}” at its set time` }); t = P.gapUntil; }
  else if (waiting && !P.gapWall) {
    const g = P.gapAfter;
    out.push({ kind: 'wait', ...(g ? { wfor: g } : {}), on: true, at: now, end: P.gapUntil, name: !g ? 'Silence between songs' : g.waitUntil ? `Silence — until ${P.hmShow(g.waitUntil)} after “${g.name}”`
      : g.waitNext ? `Silence — until the next song’s set time, after “${g.name}”` : `Silence — waiting after “${g.name}”` });
    t = P.gapUntil;
  }
  const gap = S.transition.startsWith('gap') ? +S.transition.slice(3) * 1000 : 0;
  // (the sleep timer, or “Stop at a time” — whichever comes first)
  const sleepT = S.sleep && S.sleep.mode === 'time' ? S.sleep.until : 0, stopN = P.stopAt ? P.stopAt.next(now) : null, stopT = stopN ? stopN.at : 0;
  const sleepAt = stopT && (!sleepT || stopT < sleepT) ? stopT : sleepT;
  const byStopAt = !!(sleepAt && sleepAt === stopT);
  const sleepRow = () => (byStopAt ? { kind: 'stopAt', name: `The music stops — set to stop at ${P.hmShow(stopN.c.time)}`, sub: `${stopN.c.daily ? 'every day' : 'once'} · ${stopN.c.kind === 'start' ? `the fade starts at the time (${stopN.c.fade} s)` : `silent at the time (${stopN.c.fade} s fade)`}`, stopAtId: stopN.c.id }
    : { kind: 'stop', name: 'The sleep timer stops the music' });
  const place = (s) => {
    const L = schedLen(P, s), start = Math.max(t, s.at);
    out.push(s.timed ? { kind: 'timed', at: start, end: start + L.secs * 1000, est: L.est, name: s.name, sub: s.timed.endAt ? `set to end at ${P.atLabel(s.timed.endAt)}` : `set to play at ${P.atLabel(s.timed.playAt)}${isFolderEntry(s.timed) ? ' · folder' : ''}`, track: s.timed, qi: S.queue.indexOf(s.timed), s }
      : { kind: 'sched', at: start, end: start + L.secs * 1000, est: L.est, name: s.name || 'Scheduled songs', sub: schedWords(s) + finWords(P, s) + softWords(s) + (s.pre ? ` · the music fades out ${s.pre} s before it` : ''), s, late: !s.soft && start > s.at + 30000 });
    t = start + L.secs * 1000;
  };
  const saysStop = (s) => { if (s.after === 'stop') out.push({ kind: 'stop', at: t, end: t, name: `The music stops — “${s.name || 'the schedule'}” says so` }); return s.after === 'stop'; };
  // a wait from `from` to t (its row is the last one): what comes in it — a set time, a schedule — cuts in, and the wait is
  // over → true: the music stops there
  const inWait = (row, from) => {
    const s = si < mainS.length && mainS[si].at < t - 1000 && !mainS[si].waiting ? mainS[si] : null;
    if (!s) return false;
    t = Math.max(from, s.at); row.end = t; si++; place(s);
    while (si < mainS.length && mainS[si].at <= t) { if (saysStop(s)) return true; place(mainS[si++]); }
    return saysStop(s);
  };
  let stopped = false, filled = false;       // (filled: the queue has ended and the default folder plays on)
  if (waiting && !P.gapWall && inWait(out[out.length - 1], now)) stopped = true;
  // a stretch of music: schedules due in it cut in → 'done' (go on with the next) | 'stop'
  const play = (item, secs, noCut = false) => {
    let left = secs === Infinity ? until - t : secs * 1000, first = true;
    while (left > 0 && t < until) {
      if (sleepAt && sleepAt > t && sleepAt < t + left) {
        out.push({ ...item, at: t, end: sleepAt, cont: !first, cutBy: byStopAt ? 'stopAt' : 'sleep' });
        t = sleepAt; out.push({ ...sleepRow(), at: t, end: t });
        return 'stop';
      }
      const s = !noCut && si < mainS.length && mainS[si].at < t + left ? mainS[si] : null;
      if (!s) { out.push({ ...item, at: t, end: t + left, cont: !first }); t += left; return 'done'; }
      // “after the playing song” (a song, not a live stream or a folder's turn): the song plays to its end, then the
      // schedule, then the queue goes on (the song has finished) — unless that is later than it waits at most
      const soft = !!(s.soft && !s.finish && item.kind === 'song' && !item.live && secs !== Infinity);
      if (soft && t + left <= softLimit(s)) {
        out.push({ ...item, at: t, end: t + left, cont: !first, then: s }); t += left;
        si++; place(s);
        while (si < mainS.length && mainS[si].at <= t) place(mainS[si++]);
        if (s.after === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: `The music stops — “${s.name || 'the schedule'}” says so` }); return 'stop'; }
        return 'done';
      }
      const cutAt = Math.max(t, soft ? softLimit(s) : s.at);
      if (cutAt > t) out.push({ ...item, at: t, end: cutAt, cont: !first, cut: s });
      const before = cutAt === t && first;        // (due right when this one would start: it hasn't started yet)
      left -= cutAt - t; t = cutAt;
      si++; place(s);
      while (si < mainS.length && mainS[si].at <= t) place(mainS[si++]);      // (one due meanwhile follows at once)
      // an entry with a set time due right as this one would start (a song waiting “until the next song's set time”):
      // it plays first, and this one after it
      if (s.timed && before) continue;
      if (s.after === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: `The music stops — “${s.name || 'the schedule'}” says so` }); return 'stop'; }
      if (s.after === 'next' || !(left > 1000)) return 'done';
      out.push({ kind: 'back', at: t, end: t, name: `Back to “${item.name}”`, sub: `${fmtTime(left / 1000)} left of it` });
      first = false;
    }
    return 'done';
  };
  // "wait after this song": silence, then the next one
  // (until a time of day / the next song's set time: from when the song ends, by this forecast)
  const tlWait = (tr) => {
    if (tr.stopAfter) { out.push({ kind: 'stop', at: t, end: t, name: `The music stops after “${tr.name}” (its setting)` }); return true; }
    const wl = P.waitLen(tr, t);
    if (wl > 0 && t < until) {
      const from = t;
      out.push({ kind: 'wait', wfor: tr, at: t, end: t + wl * 1000, name: `Silence — ${tr.waitUntil ? `until ${P.hmShow(tr.waitUntil)}` : fmtTime(wl)} after “${tr.name}”${tr.waitNext ? ' (until the next song’s set time)' : ''}` });
      t += wl * 1000;
      return inWait(out[out.length - 1], from);
    }
    return false;
  };
  // its set time is still to come, by this forecast
  const due = (x) => x.playAt >= until || mainS.findIndex(s => s.timed === x) >= si;
  // songs stand below x, an entry with a set time (or the queue is silent for it already): silence until its time — a
  // schedule due before then plays in it — and then it plays → false: the music stops before that (the sleep timer, a schedule)
  const silence = (x) => {
    while (t < until) {
      const s = si < mainS.length ? mainS[si] : null, to = s ? s.at : Math.max(until, x.playAt);       // (none: its time is later than the Timeline looks)
      const nt = mainS.slice(si).find(y => y.timed), wall = nt ? nt.timed : x;       // (the next set time: x, or an entry on the way to it)
      const row = (end) => { if (end > t) out.push({ kind: 'wait', wall, at: t, end, name: s && !s.timed ? `Silence — until “${s.name || 'the schedule'}” starts` : `Silence — until “${wall.name}” at its set time` }); t = Math.max(t, end); };
      if (sleepAt && sleepAt > t && sleepAt < to) { row(sleepAt); out.push({ ...sleepRow(), at: t, end: t }); return false; }
      row(to);
      if (!s) return true;
      si++; place(s);
      if (s.timed === x) return true;
      if (s.after === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: `The music stops — “${s.name || 'the schedule'}” says so` }); return false; }
    }
    return true;
  };
  const songItem = (tr, k) => { const L = P.tlLen(tr); return { kind: tr.sched ? 'schedSong' : 'song', name: tr.name || 'Song', sub: tr.fill ? 'Default folder — the queue has ended' : tr.ff ? `from “${tr.ff.entry.name}”` : tr.sched ? `scheduled ${tr.sched.finish ? 'to end at ' : ''}${tr.sched.time} · ${tr.sched.name}` : (tr.rootName || ''), qi: k, track: tr, est: L.est, live: L.live }; };
  if (!playing && P.queueEnded) notes.push('The queue has played to its end — the times are as if you press Play now: it starts again from the top.');
  else if (!playing) notes.push(P.main.state.loaded ? 'Paused — the times are as if you press Play now.' : 'Nothing is playing — the times are as if you press Play now. The schedules play at their times anyway.');
  if (S.shuffle) notes.push('Shuffle is on: which song comes after this one isn’t known yet, so only the schedules are shown after it.');
  const fillRow = () => ({ kind: 'fill', at: t, end: t, name: `Default folder “${P.fillName()}”`, sub: 'the queue has ended: its songs play on' });
  let cur = playing || !P.queueEnded ? S.queue[S.current] : null;     // (the queue has ended: Play starts it again)
  let k = S.current;
  // a folder waiting for Play (after a wait or a stop): its own folder row, not a song that is playing
  const folderWaits = !!cur && isFolderEntry(cur);
  if (folderWaits || toCome) { cur = null; k = S.current - 1; }
  if (cur) {
    const L = P.tlLen(cur);
    const left = L.live ? Infinity : Math.max(0, (L.part && P.cutFor === cur ? P.cutBase : 0) + L.secs - P.pos);
    const run = P.schedRun && cur.sched && P.schedRun.id === cur.sched.run ? P.schedRun : null;
    if (play({ ...songItem(cur, k), cur: true }, left, !!run) === 'stop') stopped = true;
    if (!stopped && !run && tlWait(cur)) stopped = true;
    // (the last song of a folder's turn: the folder's own wait / stop after it)
    if (!stopped && !run && cur.ff && !cur.ff.entry.pfOn && !S.queue.some((y, jj) => jj > k && y.ff && y.ff.g === cur.ff.g) && tlWait(cur.ff.entry)) stopped = true;
    if (L.live && !stopped) { notes.push('A live stream plays on until it is stopped.'); stopped = true; }
    if (run && !stopped) {
      for (let j = k + 1; j < S.queue.length && !stopped; j++) {
        const x = S.queue[j];
        if (!(x.sched && x.sched.run === run.id)) continue;
        if (play(songItem(x, j), P.tlLen(x).secs, true) === 'stop') stopped = true;
      }
      if (!stopped) {
        const back = run.interrupted && S.queue.includes(run.interrupted) && !P.schedBetween(run) ? run.interrupted : null;      // (songs put before it play first)
        if (!run.wasPlaying || run.after === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: run.wasPlaying ? 'The music stops — the schedule says so' : 'The music stays stopped (it wasn’t playing before the schedule)' }); stopped = true; }
        else if (run.after === 'resume' && back && back.playAt > t && P.atTurn(S.queue.indexOf(back))) { toCome = back; k = S.queue.indexOf(back) - 1; }      // (silent again until its set time)
        else if (run.after === 'resume' && back) {
          out.push({ kind: 'back', at: t, end: t, name: `Back to “${back.name}”`, sub: `from ${fmtTime(run.position)}` });
          const bk = S.queue.indexOf(back);
          if (play(songItem(back, bk), Math.max(0, P.tlLen(back).secs - run.position)) === 'stop') stopped = true;
          k = bk;
        } else { const p = Math.max(run.at, S.queue.findIndex(x => x.sched && x.sched.run === run.id)), nx = S.queue.findIndex((x, j) => j >= p && !(x.sched && x.sched.run === run.id)); k = nx < 0 ? S.queue.length - 1 : nx - 1; if (nx >= 0 && S.queue[nx].playAt > t && P.atTurn(nx)) toCome = S.queue[nx]; }
      }
    }
  } else if (!folderWaits && !toCome) k = P.firstToPlay() - 1;
  // the songs after it (not with shuffle, nor "loop one", nor "stop after each song")
  if (!stopped && S.loopMode === 'one' && cur) { notes.push('Loop one: this song plays again and again.'); stopped = true; }
  if (!stopped && S.stopEach && cur) { out.push({ kind: 'stop', at: t, end: t, name: 'Stops after this song (Stop after each song is on)' }); stopped = true; }
  if (!stopped && S.sleep && S.sleep.mode === 'end' && cur) { out.push({ kind: 'stop', at: t, end: t, name: 'The sleep timer stops the music after this song' }); stopped = true; }
  // a folder playing up to a time: the rest of its time, then what it says
  const pfE = cur && cur.ff && cur.ff.entry.pfOn && P.pfTimed(cur.ff.entry) ? cur.ff.entry : null;
  if (!stopped && pfE && !S.shuffle) {
    const rest = Math.max(0, P.pfRemain(pfE) - P.curLeft());
    if (rest > 1 && play({ kind: 'folder', name: pfE.name, sub: `more of its songs — it plays ${P.pfWords(pfE)}`, qi: S.queue.indexOf(pfE), track: pfE, est: true }, rest) === 'stop') stopped = true;
    if (!stopped && tlWait(pfE)) stopped = true;
    if (!stopped && P.foOf(pfE).then === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: `The music stops after “${pfE.name}” (its option)` }); stopped = true; }
  }
  if (!stopped && !S.shuffle) {
    const curG = cur && cur.ff ? cur.ff.g : null;
    let steps = 0, wrapped = false;
    for (let j = k + 1; t < until && steps < 400; j++, steps++) {
      if (j >= S.queue.length) {
        if (S.loopMode === 'all' && S.queue.length && !wrapped) { j = -1; wrapped = true; continue; }
        // nothing is left to play, but an entry with a set time is still to come: music until then, or silence
        const later = S.queue.filter(y => y.playAt && !y.ff && due(y)).sort((a, b) => a.playAt - b.playAt), x0 = later[0];
        const noWait = () => { const l = out[out.length - 1]; if (l && l.kind === 'wait' && l.wfor && !l.on && l.end === t) { out.pop(); t = l.at; } };      // (no wait after the last song)
        if (x0 && ((P.gapMus.before(x0) && x0.playAt - t >= GAP_MIN * 1000) || (!P.fillReady() && later.slice(1).some(y => P.gapMus.before(y))))) {
          if (P.gapMus.before(x0)) noWait();
          if (!silence(x0) || (t < until && tlWait(x0))) { stopped = true; break; }
          j = S.queue.length - 1; continue;
        }
        noWait();
        // (with a default folder — Settings — its songs play on from here; which ones is not known)
        if (P.fillReady()) { filled = true; out.push(fillRow()); break; }
        out.push({ kind: 'end', at: t, end: t, name: 'End of the queue' }); break;
      }
      const x = S.queue[j];
      if (x.sched) continue;                                  // (scheduled songs: only while their run plays)
      if (x.playAt && !x.ff && (x === toCome || (P.atHeld(j) && !wrapped)) && due(x)) {
        if (!silence(x) || (t < until && tlWait(x))) { stopped = true; break; }
        continue;
      }
      if (x.playAt) continue;                                 // (it plays at its set time)
      if (x.ff && x.ff.g !== curG) continue;                  // (songs of another folder turn)
      if (pfE && x.ff && x.ff.g === curG) continue;           // (a folder playing up to a time: its time, above)
      if (wrapped && j >= Math.max(0, S.current)) { notes.push('Loop all: the queue starts again from the top.'); break; }
      const prev = j > 0 ? S.queue[j - 1] : null;
      if (gap && !(prev && P.waitLen(prev, t) > 0)) t += gap;
      if (isFolderEntry(x)) {
        const L = P.tlFolderLen(x, t), o = P.foOf(x), timed = P.pfTimed(x);
        if (play({ kind: 'folder', name: x.name, sub: `folder · ${timed ? `plays ${P.pfWords(x)}` : P.foWords(o)}`, qi: j, track: x, est: !timed }, L.secs) === 'stop') { stopped = true; break; }
        if (tlWait(x)) { stopped = true; break; }
        const th = timed && o.then === 'again' ? 'next' : o.then;
        if (th === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: `The music stops after “${x.name}” (its option)` }); stopped = true; break; }
        if (th === 'again') { notes.push(`“${x.name}” plays again and again (its option), so the queue doesn’t go on after it.`); stopped = true; break; }
        continue;
      }
      const L = P.tlLen(x);
      if (play(songItem(x, j), L.live ? Infinity : L.secs) === 'stop') { stopped = true; break; }
      if (tlWait(x)) { stopped = true; break; }
      if (L.live) { notes.push('A live stream plays on until it is stopped.'); stopped = true; break; }
      // the last song of the folder turn playing now: what the folder says after its songs
      if (x.ff && x.ff.g === curG && !S.queue.some((y, jj) => jj > j && y.ff && y.ff.g === curG)) {
        if (tlWait(x.ff.entry)) { stopped = true; break; }
        const th = P.foOf(x.ff.entry).then;
        if (th === 'stop') { out.push({ kind: 'stop', at: t, end: t, name: `The music stops after “${x.ff.entry.name}” (its option)` }); stopped = true; break; }
        if (th === 'again') { notes.push(`“${x.ff.entry.name}” plays again and again (its option).`); stopped = true; break; }
      }
    }
  }
  // schedules after the music: they play by themselves (nothing starts after them — but the default folder goes on
  // after them, unless the schedule says “stop”)
  while (si < mainS.length) {
    const s = mainS[si++]; t = Math.max(t, s.at); if (s.at >= until) break; place(s);
    if (filled && s.after === 'stop') { filled = false; out.push({ kind: 'stop', at: t, end: t, name: `The music stops — “${s.name || 'the schedule'}” says so` }); }
    else out.push(filled ? fillRow() : { kind: 'stop', at: t, end: t, name: 'Then silence (no music was playing)' });
  }
  out.sort((a, b) => a.at - b.at || (a.kind === 'side') - (b.kind === 'side'));
  // (nothing plays now: the silence it stands in goes on until Play)
  if (!playing) { const x = out.find(y => y.kind !== 'side' && y.kind !== 'skip'); if (x && x.kind === 'wait' && x.at < now + 1000) x.idle = true; }
  // the silences that music fills (gap-fill.js): mus — the folder's name
  const G = P.gapMus;
  for (let i = 0; i < out.length; i++) {
    const x = out[i], l = G.lent; if (x.idle || x.kind !== 'wait') continue;
    // (the music of a wait before a set time: as long as the wait, then silence)
    const lent = !!(x.wall && l && l.e === x.wall && x.wall.gapFill === undefined && !G.gaps());
    if (lent && l.until > x.at && l.until < x.end - 1000) { out.splice(i + 1, 0, { ...x, at: l.until, quiet: true }); x.end = l.until; }
    const f = !x.quiet && !S.stopEach && x.end - x.at >= (x.at === now && G.on() ? 0 : GAP_MIN * 1000) ? (x.wall ? G.before(x.wall) : x.wfor ? G.after(x.wfor) : '') : '';
    if (f) { x.mus = G.nameOf(f); x.name = `“${x.mus}” plays — ${x.name.replace(/^Silence — /, '')}`; }
  }
  return { now, until, items: out, notes, playing, cur, ended: !playing && !!P.queueEnded };
}

const KIND = { timed: 'at' };       // (rows: song | schedSong | folder | wait | sched | at | side | skip | stop | stopAt | back | end | fill)
// the page's answer: rows with the entry's id, the header ("Playing X · ends 2:50:17 PM (0:27 left)"), the notes
function timelineJson(P, data) {
  const rows = data.items.map(x => {
    const len = x.end > x.at ? (x.end - x.at) / 1000 : 0;
    return {
      kind: KIND[x.kind] || x.kind, at: x.at, end: x.end, len, est: !!x.est, name: x.cont ? `…${x.name} (the rest)` : x.name, sub: x.sub || '',
      id: x.track && !x.cont ? P.entryId(x.track) : x.wfor ? P.entryId(x.wfor) : x.wall ? P.entryId(x.wall) : 0, current: !!x.cur, cont: !!x.cont, live: !!x.live, late: !!x.late, skipped: x.kind === 'skip',
      part: !!(x.track && x.kind !== 'wait' && !x.cont && P.cutPart(x.track)),
      // (a schedule that fades the music out before its time: the fade starts pre seconds earlier)
      text: x.cut && typeof x.cut === 'object' ? (x.cut.pre ? `fades out from ${P.clockFmt(x.end - x.cut.pre * 1000)} — “${x.cut.name || 'Schedule'}” starts at ${P.clockFmt(x.end)}`
        : `fades out at ${P.clockFmt(x.end)} — “${x.cut.name || 'Schedule'}” cuts in`) : x.cutBy === 'stopAt' ? `fades out — stops at ${P.clockFmt(x.end)}`
        : x.then ? `plays to its end — “${x.then.name || 'Schedule'}”${x.then.time ? ` (${P.hmShow(x.then.time)})` : ''} follows` : '',
      cutAt: x.cut && typeof x.cut === 'object' ? x.end : 0,
      ...(x.mus ? { mus: x.mus } : {}),              // (music from this folder fills the silence)
      ...(x.cut && typeof x.cut === 'object' && x.cut.pre ? { pre: x.cut.pre, fadeAt: x.end - x.cut.pre * 1000 } : {}),
      ...(x.stopAtId ? { stopAtId: x.stopAtId } : {}),
      ...(x.s && x.s.finish ? { finish: true, ends: x.s.time } : {}),          // (a schedule set to END at that time)
      ...(x.kind === 'timed' && x.track && x.track.endAt ? { endsAt: x.track.endAt } : {}),      // (a song of the queue set to end at a time)
      ...(x.s && x.s.soft && x.kind === 'sched' ? { soft: x.s.soft, ...(x.s.waiting ? { waiting: true } : {}) } : {}),      // (…or to wait for the playing song)
    };
  });
  const cur = data.cur, gm = P.gapMus.on() ? P.gapMus : null;
  let playing = null;
  if (gm) {              // (music fills the silence: its song — until it ends, or the silence does)
    const left = Math.max(0, Math.min((gm.dur - gm.pos) / Math.max(0.5, P.S.speed), (gm.until - data.now) / 1000));
    playing = { name: gm.t.name || '', id: 0, paused: gm.held, live: false, est: false, left, endsAt: data.now + left * 1000, folder: gm.nameOf(gm.folder) };
  } else if (cur) {
    const L = P.tlLen(cur), left = L.live ? 0 : Math.max(0, (L.part && P.cutFor === cur ? P.cutBase : 0) + L.secs - P.pos);
    playing = { name: cur.name || '', id: P.entryId(cur), paused: !data.playing, live: !!L.live, est: !!L.est, left, endsAt: L.live ? 0 : data.now + left * 1000 };
  }
  return { ok: true, now: data.now, until: data.until, playing, ended: data.ended, rows, notes: data.notes, clock12: !!P.S.clock12 };
}

module.exports = { buildTimeline, timelineJson, schedLen };
