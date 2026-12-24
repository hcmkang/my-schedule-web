// N04 공동 일정 (개인 일정도 같은 길로 다룬다) - 화면의 입력 창(S05)과 똑같은 검사를 서버에서도 한다
import { Stop, now } from './N03_data.js';
import { audit } from './N08_log.js';
import { sha, me } from './N01_auth.js';
import { perm } from './N02_orgs.js';

const TEXT = ['kind', 'title', 'start', 'end', 'from', 'to', 'repeat', 'until', 'place', 'memo'];
const isDay = s => /^\d{4}-\d\d-\d\d$/.test(s) && s >= '1900' && s < '2101' && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const isTime = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const bad = text => { throw new Stop(400, text); };

// 보낸 내용을 e에 덮어쓰고, 잘못된 곳이 있으면 멈춘다
function check(e, b) {
  for (const k of TEXT) { if (k in b) { if (typeof b[k] !== 'string') bad('보낸 내용의 모양이 맞지 않습니다.'); e[k] = k === 'memo' ? b[k] : b[k].trim(); } e[k] ??= ''; }
  for (const k of ['days', 'skips']) {
    if (k in b) {
      if (!Array.isArray(b[k])) bad('보낸 내용의 모양이 맞지 않습니다.');
      const l = [...new Set(b[k].map(String))].sort();
      if (l.length > 400 || !l.every(x => k === 'days' ? /^[0-6]$/.test(x) : isDay(x))) bad('보낸 내용의 모양이 맞지 않습니다.');
      e[k] = l.join();
    }
    e[k] ??= '';
  }
  if (!['lesson', 'event', 'task', 'personal'].includes(e.kind)) bad('종류를 골라 주세요.');
  if (!e.title) bad('제목을 적어 주세요.');
  if (e.title.length > 100 || e.place.length > 100 || e.memo.length > 2000) bad('글이 너무 깁니다.');
  if (['start', 'end', 'until'].some(k => e[k] && !isDay(e[k]))) bad('날짜를 확인해 주세요.');
  if (['from', 'to'].some(k => e[k] && !isTime(e[k]))) bad('시간을 확인해 주세요.');
  if (e.kind === 'task') {
    if (!e.start && e.from) bad('마감 시간을 쓰려면 날짜도 정해 주세요.');
    return Object.assign(e, { end: e.start, to: '', repeat: 'none', until: '', days: '' });
  }
  if (!e.start) bad('날짜를 정해 주세요.');
  e.repeat ||= 'none';
  if (!['none', 'weekly', 'yearly'].includes(e.repeat)) bad('되풀이를 골라 주세요.');
  if (e.repeat !== 'none' || !e.end) e.end = e.start;
  if (e.end < e.start) bad('끝나는 날은 시작 날짜와 같거나 뒤여야 합니다.');
  if (e.to && !e.from) bad('시작 시간을 적어 주세요.');
  if (e.to && e.end === e.start && e.to <= e.from) bad('끝 시간은 시작 시간보다 뒤여야 합니다.');
  if (e.repeat !== 'weekly') return Object.assign(e, { days: '', until: '' });
  if (!e.days) bad('요일을 하나 이상 골라 주세요.');
  if (e.until && e.until < e.start) bad('마지막 날은 첫날과 같거나 뒤여야 합니다.');
  return e;
}

const GONE = '찾을 수 없습니다. 다른 사람이 이미 지운 일정일 수 있습니다.';
async function needWrite(d, user, calendar) {
  const p = await perm(d, user, calendar);
  if (p === 0) throw new Stop(404, GONE);
  if (p === 1) throw new Stop(403, '이 달력은 볼 수만 있습니다.');
}
// 고치거나 지우기 전에: 권한이 있는지, 그사이 남이 고치지 않았는지
async function findToEdit(d, q) {
  const e = await d.one`SELECT * FROM events WHERE id=${q.at(1)}`;
  if (!e) throw new Stop(404, GONE);
  await needWrite(d, q.user, e.calendar_id);
  if (q.body.rev !== e.rev) {
    const u = await d.one`SELECT name FROM users WHERE id=${e.edited_by}`;
    throw new Stop(409, `그사이 ${u?.name ?? '다른 회원'}님이 이 일정을 고쳤습니다. 창을 닫고 다시 열어 바뀐 내용을 확인해 주세요.`);
  }
  return e;
}
const touch = (d, calendar) => d.x`UPDATE calendars SET rev=rev+1 WHERE id=${calendar}`;

export async function create(db, q) {
  const id = q.str('id', 40, '번호'), cal = q.str('calendarId', 64, '달력');
  if (!/^e[0-9a-f]{24}$/.test(id)) bad('일정 번호의 모양이 맞지 않습니다.');
  const e = check({}, q.body);
  await db.tx(async d => {
    await needWrite(d, q.user, cal);
    const old = await d.one`SELECT made_by,calendar_id FROM events WHERE id=${id}`;
    if (old) {                                                // 답을 못 받아 다시 보낸 경우다. 두 건이 되지 않게 한다
      if (old.made_by === q.user && old.calendar_id === cal) return;
      throw new Stop(409, '이미 쓰고 있는 번호입니다.');
    }
    if ((await d.one`SELECT count(*)::int AS n FROM events WHERE calendar_id=${cal}`).n >= 5000) throw new Stop(409, '한 달력에는 일정을 5,000개까지 넣을 수 있습니다.');
    await d.x`INSERT INTO events(id,calendar_id,kind,title,"start","end","from","to","repeat","until",place,memo,days,skips,made_by,edited_by,edited_at)
      VALUES(${id},${cal},${e.kind},${e.title},${e.start},${e.end},${e.from},${e.to},${e.repeat},${e.until},${e.place},${e.memo},${e.days},${e.skips},${q.user},${q.user},${now()})`;
    await touch(d, cal);
    await audit(d, '일정', q.user, '넣기', id, q.ip);
  });
}
export const update = (db, q) => db.tx(async d => {
  const id = q.at(1), old = await findToEdit(d, q), cal = old.calendar_id, to = 'calendarId' in q.body ? q.str('calendarId', 64, '달력') : cal;
  if (to !== cal) await needWrite(d, q.user, to);
  const e = check({ ...old }, q.body);
  await d.x`UPDATE events SET calendar_id=${to},kind=${e.kind},title=${e.title},"start"=${e.start},"end"=${e.end},"from"=${e.from},"to"=${e.to},"repeat"=${e.repeat},"until"=${e.until},
    place=${e.place},memo=${e.memo},days=${e.days},skips=${e.skips},rev=rev+1,edited_by=${q.user},edited_at=${now()} WHERE id=${id}`;
  await touch(d, cal);
  if (to !== cal) {                                           // 달력을 옮겼으면, 이제 볼 수 없는 사람의 끝냄 표시를 지운다
    await touch(d, to);
    for (const x of await d.q`SELECT user_id FROM done WHERE event_id=${id}`) if (await perm(d, x.user_id, to) === 0) await d.x`DELETE FROM done WHERE event_id=${id} AND user_id=${x.user_id}`;
  }
  await audit(d, '일정', q.user, '고치기', id, q.ip);
});
export const remove = (db, q) => db.tx(async d => {
  const id = q.at(1), e = await findToEdit(d, q);
  await d.x`DELETE FROM done WHERE event_id=${id}`;
  await d.x`DELETE FROM events WHERE id=${id}`;
  await touch(d, e.calendar_id);
  await audit(d, '일정', q.user, '지우기', id, q.ip);
});
// 할 일의 끝냄은 사람마다 따로 표시한다. 보기만 하는 구성원도 자기 것은 표시할 수 있다
export const done = (db, q) => db.tx(async d => {
  const id = q.at(1), e = await d.one`SELECT calendar_id FROM events WHERE id=${id}`;
  if (!e || await perm(d, q.user, e.calendar_id) === 0) throw new Stop(404, GONE);
  if (q.yes('done')) await d.x`INSERT INTO done VALUES(${id},${q.user}) ON CONFLICT DO NOTHING`;
  else await d.x`DELETE FROM done WHERE event_id=${id} AND user_id=${q.user}`;
  await d.x`UPDATE users SET donerev=donerev+1 WHERE id=${q.user}`;
});

const out = e => ({ ...Object.fromEntries(TEXT.map(k => [k, e[k]])), id: e.id, calendarId: e.calendar_id, rev: e.rev, by: e.who ?? '', at: e.edited_at, done: e.isdone, days: e.days ? e.days.split(',').map(Number) : [], skips: e.skips ? e.skips.split(',') : [] });

// 볼 수 있는 달력과 일정. 바뀐 것이 없으면 "같음"이라고만 답한다
export const list = (db, q) => db.tx(async d => {
  const cals = await d.q`SELECT c.id,c.name,c.rev,o.name AS org,c.org_id IS NOT NULL AS shared,(c.org_id IS NULL OR (NOT o.suspended AND (m.role<>'member' OR w.user_id IS NOT NULL))) AS write
    FROM calendars c LEFT JOIN orgs o ON o.id=c.org_id LEFT JOIN members m ON m.org_id=c.org_id AND m.user_id=${q.user} LEFT JOIN writers w ON w.calendar_id=c.id AND w.user_id=${q.user}
    WHERE c.user_id=${q.user} OR m.user_id IS NOT NULL ORDER BY c.org_id IS NOT NULL,o.name,c.name`;
  const stamp = await sha(JSON.stringify([(await d.one`SELECT donerev FROM users WHERE id=${q.user}`).donerev, cals]));
  if (q.stamp === stamp) return { same: true };
  const events = await d.q`SELECT e.*,u.name AS who,x.user_id IS NOT NULL AS isdone FROM events e LEFT JOIN users u ON u.id=e.edited_by LEFT JOIN done x ON x.event_id=e.id AND x.user_id=${q.user} WHERE e.calendar_id=ANY(${cals.map(c => c.id)}::text[])`;
  return { stamp, calendars: cals, events: events.map(out) };
});
// N09: 내 자료 내려받기
export async function exportMine(db, q) {
  await audit(db, '회원', q.user, '내 자료 내려받기', '', q.ip);
  const events = await db.q`SELECT e.*,x.user_id IS NOT NULL AS isdone FROM events e JOIN calendars c ON c.id=e.calendar_id LEFT JOIN done x ON x.event_id=e.id AND x.user_id=${q.user} WHERE c.user_id=${q.user}`;
  return { '만든 때': now(), '회원': await me(db, q), '개인 일정': events.map(out) };
}
