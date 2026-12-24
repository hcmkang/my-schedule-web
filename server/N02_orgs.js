// N02 조직과 권한 - 권한은 모두 여기서 확인한다. 화면에서 버튼을 숨기는 것은 막은 것이 아니다
// owner 소유자, admin 관리자, member 구성원
import { Stop, unix, now } from './N03_data.js';
import { audit } from './N08_log.js';
import { token, sha, guard } from './N01_auth.js';

// 이 회원이 이 달력을 0 볼 수 없음, 1 보기만, 2 고칠 수 있음
export async function perm(d, user, calendar) {
  const c = await d.one`SELECT c.user_id,c.org_id,o.suspended,m.role,w.user_id AS writer FROM calendars c LEFT JOIN orgs o ON o.id=c.org_id
    LEFT JOIN members m ON m.org_id=c.org_id AND m.user_id=${user} LEFT JOIN writers w ON w.calendar_id=c.id AND w.user_id=${user} WHERE c.id=${calendar}`;
  if (!c) return 0;
  if (!c.org_id) return c.user_id === user ? 2 : 0;
  if (!c.role) return 0;
  if (c.suspended) return 1;                                   // 이용 정지면 보기만
  return c.role !== 'member' || c.writer ? 2 : 1;
}
const roleOf = async (d, user, org) => (await d.one`SELECT role FROM members WHERE org_id=${org} AND user_id=${user}`)?.role ?? '';
// 구성원이 아니면 조직이 있는지조차 알려 주지 않는다
async function need(d, q, manage) {
  const role = await roleOf(d, q.user, q.at(1));
  if (!role) throw new Stop(404, '찾을 수 없습니다.');
  if (manage && role === 'member') throw new Stop(403, '관리자만 할 수 있습니다.');
  if (!['GET', 'DELETE'].includes(q.method) && (await d.one`SELECT suspended FROM orgs WHERE id=${q.at(1)}`).suspended) throw new Stop(403, '이용이 정지된 조직입니다.');
  return role;
}

export async function create(db, q) {
  const name = q.str('name', 60, '조직 이름'), id = 'o' + token(12);
  await db.tx(async d => {
    if ((await d.one`SELECT count(*)::int AS n FROM members WHERE user_id=${q.user} AND role='owner'`).n >= 10) throw new Stop(409, '조직은 10개까지 만들 수 있습니다.');
    await d.x`INSERT INTO orgs(id,name,plan,created) VALUES(${id},${name},'시험판',${now()})`;
    await d.x`INSERT INTO members VALUES(${id},${q.user},'owner',${now()})`;
    await d.x`INSERT INTO calendars(id,org_id,name) VALUES(${'c' + token(12)},${id},'공동 일정')`;
    await audit(d, '조직', q.user, '조직 만들기', id, q.ip);
  });
  return { id };
}
export async function get(db, q) {
  const id = q.at(1), role = await need(db, q, false);
  const o = await db.one`SELECT id,name,plan,suspended FROM orgs WHERE id=${id}`;
  if (!o) throw new Stop(404, '찾을 수 없습니다.');
  const members = await db.q`SELECT u.id,u.name,u.email,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.org_id=${id} ORDER BY u.name`;
  if (role === 'member') members.forEach(m => m.email = '');     // 이메일은 관리하는 사람에게만 보인다
  const writers = await db.q`SELECT w.calendar_id,w.user_id FROM writers w JOIN calendars c ON c.id=w.calendar_id WHERE c.org_id=${id}`;
  const calendars = (await db.q`SELECT id,name FROM calendars WHERE org_id=${id} ORDER BY name`).map(c => ({ ...c, writers: writers.filter(w => w.calendar_id === c.id).map(w => w.user_id) }));
  return { ...o, role, members, calendars };
}
export const remove = (db, q) => db.tx(async d => {
  if (await need(d, q, true) !== 'owner') throw new Stop(403, '소유자만 조직을 삭제할 수 있습니다.');
  const id = q.at(1);
  if (q.str('name', 60, '조직 이름') !== (await d.one`SELECT name FROM orgs WHERE id=${id}`).name) throw new Stop(400, '조직 이름이 맞지 않습니다.');
  for (const c of await d.q`SELECT id FROM calendars WHERE org_id=${id}`) await dropCalendar(d, c.id);
  await d.x`DELETE FROM invites WHERE org_id=${id}`;
  await d.x`DELETE FROM members WHERE org_id=${id}`;
  await d.x`DELETE FROM orgs WHERE id=${id}`;
  await audit(d, '조직', q.user, '조직 삭제', id, q.ip);
});

// ───── 구성원 ─────
export async function invite(db, q) {
  const role = q.str('role', 10, '권한'), code = token(16), hash = await sha(code);
  if (!['member', 'admin'].includes(role)) throw new Stop(400, '권한을 골라 주세요.');
  await db.tx(async d => {
    if (await need(d, q, true) !== 'owner' && role === 'admin') throw new Stop(403, '관리자는 소유자만 초대할 수 있습니다.');
    await d.x`DELETE FROM invites WHERE expires<${unix()}`;
    await d.x`INSERT INTO invites VALUES(${hash},${q.at(1)},${role},${unix() + 7 * 86400})`;
    await audit(d, '조직', q.user, '초대 만들기', q.at(1), q.ip);
  });
  return { code };
}
export async function join(db, q) {
  await guard(db, q);
  const hash = await sha(q.str('code', 64, '초대 번호'));
  return db.tx(async d => {
    const v = await d.one`SELECT i.org_id,i.role,o.name,o.suspended FROM invites i JOIN orgs o ON o.id=i.org_id WHERE i.hash=${hash} AND i.expires>${unix()}`;
    if (!v) throw new Stop(404, '쓸 수 없는 초대입니다. 이미 썼거나 7일이 지났습니다.');
    if (v.suspended) throw new Stop(403, '이용이 정지된 조직입니다.');
    if (await roleOf(d, q.user, v.org_id)) throw new Stop(409, '이미 들어 있는 조직입니다.');
    if (!q.yes('yes')) return { name: v.name, role: v.role };     // 먼저 이름을 보여 주고 묻는다
    await d.x`DELETE FROM invites WHERE hash=${hash}`;
    await d.x`INSERT INTO members VALUES(${v.org_id},${q.user},${v.role},${now()})`;
    await audit(d, '조직', q.user, '조직 들어가기', v.org_id, q.ip);
    return { id: v.org_id };
  });
}
async function keepOwner(d, org, user) {
  if (!await d.one`SELECT 1 AS n FROM members WHERE org_id=${org} AND role='owner' AND user_id<>${user}`) throw new Stop(409, '소유자가 한 명은 있어야 합니다. 다른 사람을 먼저 소유자로 정해 주세요.');
}
export const setRole = (db, q) => db.tx(async d => {
  const org = q.at(1), who = q.at(3), role = q.str('role', 10, '권한');
  if (await need(d, q, true) !== 'owner') throw new Stop(403, '소유자만 권한을 바꿀 수 있습니다.');
  if (!['owner', 'admin', 'member'].includes(role)) throw new Stop(400, '권한을 골라 주세요.');
  const old = await roleOf(d, who, org);
  if (!old) throw new Stop(404, '찾을 수 없습니다.');
  if (old === 'owner' && role !== 'owner') await keepOwner(d, org, who);
  await d.x`UPDATE members SET role=${role} WHERE org_id=${org} AND user_id=${who}`;
  await audit(d, '조직', q.user, '권한 변경 ' + role, `${org} ${who}`, q.ip);
});
export const removeMember = (db, q) => db.tx(async d => {
  const org = q.at(1), who = q.at(3), mine = await need(d, q, false), role = await roleOf(d, who, org);
  if (!role) throw new Stop(404, '찾을 수 없습니다.');
  if (who !== q.user && !(mine === 'owner' || (mine === 'admin' && role === 'member'))) throw new Stop(403, '이 구성원을 내보낼 권한이 없습니다.');
  if (role === 'owner') await keepOwner(d, org, who);
  await d.x`DELETE FROM done WHERE user_id=${who} AND event_id IN (SELECT e.id FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE c.org_id=${org})`;
  await d.x`DELETE FROM writers WHERE user_id=${who} AND calendar_id IN (SELECT id FROM calendars WHERE org_id=${org})`;
  await d.x`DELETE FROM members WHERE org_id=${org} AND user_id=${who}`;
  await audit(d, '조직', q.user, '구성원 내보내기', `${org} ${who}`, q.ip);
});

// ───── 공동 달력 ─────
export const addCalendar = (db, q) => db.tx(async d => {
  const name = q.str('name', 40, '달력 이름');
  await need(d, q, true);
  if ((await d.one`SELECT count(*)::int AS n FROM calendars WHERE org_id=${q.at(1)}`).n >= 20) throw new Stop(409, '달력은 20개까지 만들 수 있습니다.');
  await d.x`INSERT INTO calendars(id,org_id,name) VALUES(${'c' + token(12)},${q.at(1)},${name})`;
  await audit(d, '조직', q.user, '달력 만들기', q.at(1), q.ip);
});
const needCalendar = async (d, q) => { if (!await d.one`SELECT 1 AS n FROM calendars WHERE id=${q.at(3)} AND org_id=${q.at(1)}`) throw new Stop(404, '찾을 수 없습니다.'); };
export const removeCalendar = (db, q) => db.tx(async d => {
  await need(d, q, true); await needCalendar(d, q);
  await dropCalendar(d, q.at(3));
  await audit(d, '조직', q.user, '달력 삭제', q.at(3), q.ip);
});
export async function dropCalendar(d, id) {
  await d.x`DELETE FROM done WHERE event_id IN (SELECT id FROM events WHERE calendar_id=${id})`;
  await d.x`DELETE FROM events WHERE calendar_id=${id}`;
  await d.x`DELETE FROM writers WHERE calendar_id=${id}`;
  await d.x`DELETE FROM calendars WHERE id=${id}`;
}
// 구성원 한 명이 이 달력을 고칠 수 있게 하거나 막는다
export const setWriter = (db, q) => db.tx(async d => {
  const who = q.str('user', 64, '구성원'), can = q.yes('write');
  await need(d, q, true); await needCalendar(d, q);
  if (!await roleOf(d, who, q.at(1))) throw new Stop(404, '찾을 수 없습니다.');
  if (can) await d.x`INSERT INTO writers VALUES(${q.at(3)},${who}) ON CONFLICT DO NOTHING`;
  else await d.x`DELETE FROM writers WHERE calendar_id=${q.at(3)} AND user_id=${who}`;
  await audit(d, '조직', q.user, can ? '쓰기 허락' : '쓰기 막기', `${q.at(3)} ${who}`, q.ip);
});
