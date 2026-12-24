// N01 회원과 로그인 - 가입, 로그인, 로그아웃, 비밀번호 바꾸기, 탈퇴
import { Stop, unix, now } from './N03_data.js';
import { audit } from './N08_log.js';
import { dropCalendar } from './N02_orgs.js';

export const COOKIE = '__Host-schedule';
const DAYS = 7, TRIES = 5, LOCK = 600, IP_TRIES = 60;          // 7일 동안 로그인 유지, 5번 틀리면 10분 잠금
const bytes = t => new TextEncoder().encode(t);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

// ───── 비밀번호와 임의 번호 ─────
export const token = n => hex(crypto.getRandomValues(new Uint8Array(n)));
export const sha = async t => hex(await crypto.subtle.digest('SHA-256', bytes(t)));
async function stretch(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt, iterations: rounds }, key, 256));
}
const b64 = b => btoa(String.fromCharCode(...b)), un64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
// 되돌릴 수 없는 값으로 바꾼다. 일부러 21만 번 되풀이해 추측을 어렵게 한다
export async function hashPassword(password) { const salt = crypto.getRandomValues(new Uint8Array(16)); return `pbkdf2-sha512$210000$${b64(salt)}$${b64(await stretch(password, salt, 210000))}`; }
// 없는 회원일 때도 같은 계산을 해서, 걸린 시간으로 가입 여부를 알 수 없게 한다
export async function verify(password, saved) {
  const [, rounds, salt, want] = (saved || `pbkdf2-sha512$210000$${b64(new Uint8Array(16))}$${b64(new Uint8Array(32))}`).split('$');
  const a = un64(want), b = await stretch(password, un64(salt), +rounds);
  let diff = 0; for (let i = 0; i < 32; i++) diff |= a[i] ^ b[i];
  return diff === 0 && !!saved;
}
// 환경 변수로 정한 번호와 같은지 본다. 정하지 않았거나 8자보다 짧으면 언제나 거짓
export const sameCode = async (given, wanted) => typeof wanted === 'string' && wanted.length >= 8 && await sha(given) === await sha(wanted);

export function readEmail(q) {
  const e = q.str('email', 200, '이메일').toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e)) throw new Stop(400, '이메일 주소를 확인해 주세요.');
  return e;
}
export function readNew(q, name) {
  const p = q.raw(name);
  if (p.length < 10 || p.length > 200) throw new Stop(400, '비밀번호는 10자 이상으로 정해 주세요.');
  return p;
}
// 인터넷에 열려 있으므로, 한 곳에서 너무 많이 시도하면 막는다
export async function guard(db, q) {
  const t = unix();
  const r = await db.one`INSERT INTO ip_tries AS i VALUES(${q.ip},1,${t + LOCK}) ON CONFLICT (ip) DO UPDATE SET n=CASE WHEN i.until<${t} THEN 1 ELSE i.n+1 END, until=CASE WHEN i.until<${t} THEN ${t + LOCK} ELSE i.until END RETURNING n`;
  if (r.n > IP_TRIES) throw new Stop(429, '시도가 너무 많습니다. 10분 뒤 다시 해 주세요.');
}

// ───── 가입과 로그인 ─────
export async function signUp(db, q) {
  const email = readEmail(q), name = q.str('name', 30, '이름'), pw = readNew(q, 'password'), code = q.str('invite', 100, '가입 번호');
  if (!q.yes('agree')) throw new Stop(400, '약관과 개인정보 안내에 동의해야 가입할 수 있습니다.');
  if (!q.yes('over14')) throw new Stop(400, '지금은 만 14세 이상만 가입할 수 있습니다.');
  await guard(db, q);
  // 시험판이라 초대받은 사람만 가입한다: 운영자가 정한 가입 번호이거나, 아직 쓸 수 있는 조직 초대
  if (!await sameCode(code, q.env.SIGNUP_CODE) && !await db.one`SELECT 1 AS n FROM invites WHERE hash=${await sha(code)} AND expires>${unix()}`) throw new Stop(403, '가입 번호가 맞지 않습니다. 초대한 사람에게 확인해 주세요.');
  const hash = await hashPassword(pw), id = 'u' + token(12);
  await db.tx(async d => {
    if (await d.one`SELECT id FROM users WHERE email=${email}`) throw new Stop(409, '이미 가입한 이메일입니다.');
    await d.x`INSERT INTO users(id,email,name,pw,created,agreed) VALUES(${id},${email},${name},${hash},${now()},${'시험판 ' + now()})`;
    await d.x`INSERT INTO calendars(id,user_id,name) VALUES(${'c' + token(12)},${id},'내 일정')`;
    await audit(d, '회원', id, '가입', '', q.ip);
  });
  await begin(db, q, id);
}

// 비밀번호를 계산하기 전에 횟수부터 올린다. 한꺼번에 많이 보내도 다섯 번을 넘길 수 없다
const count = (db, id) => db.tx(async d => {
  const u = await d.one`SELECT fails,locked FROM users WHERE id=${id}`;
  if (Number(u.locked) > unix()) throw new Stop(429, '여러 번 틀려 잠시 막았습니다. 10분 뒤 다시 해 주세요.');
  if (u.fails >= TRIES) { await d.x`UPDATE users SET fails=0, locked=${unix() + LOCK} WHERE id=${id}`; throw new Stop(429, '여러 번 틀려 잠시 막았습니다. 10분 뒤 다시 해 주세요.', true); }
  await d.x`UPDATE users SET fails=fails+1 WHERE id=${id}`;
});
export async function login(db, q) {
  const email = readEmail(q), pw = q.raw('password');
  if (pw.length > 200) throw new Stop(400, '비밀번호를 확인해 주세요.');
  await guard(db, q);
  const u = await db.one`SELECT id,pw FROM users WHERE email=${email} AND deleted IS NULL`;
  if (u) await count(db, u.id);
  if (!await verify(pw, u?.pw)) {
    if (u) await audit(db, '회원', u.id, '로그인 실패', '', q.ip);
    throw new Stop(401, '이메일이나 비밀번호가 맞지 않습니다.');
  }
  await db.x`UPDATE users SET fails=0 WHERE id=${u.id}`;
  await audit(db, '회원', u.id, '로그인', '', q.ip);
  await begin(db, q, u.id);
}
// 로그인 표를 만든다. 데이터베이스에는 표의 지문만 남겨, 자료가 새도 로그인할 수 없게 한다
async function begin(db, q, id) {
  const t = token(32);
  await db.x`DELETE FROM sessions WHERE expires<${unix()}`;
  await db.x`DELETE FROM ip_tries WHERE until<${unix()}`;
  await db.x`INSERT INTO sessions VALUES(${await sha(t)},${id},${unix() + DAYS * 86400})`;
  q.user = id;
  q.setCookie(COOKIE, t, DAYS * 86400);
}
export async function need(db, q) {
  const t = q.cookie(COOKIE);
  const s = t && await db.one`SELECT user_id FROM sessions WHERE hash=${await sha(t)} AND expires>${unix()}`;
  if (!s) throw new Stop(401, '로그인해 주세요.');
  q.user = s.user_id;
}
export async function logout(db, q) {
  await db.x`DELETE FROM sessions WHERE hash=${await sha(q.cookie(COOKIE))}`;
  q.setCookie(COOKIE, '', 0);
  await audit(db, '회원', q.user, '로그아웃', '', q.ip);
}

// ───── 내 정보 ─────
export async function me(db, q) {
  const u = await db.one`SELECT id,email,name FROM users WHERE id=${q.user}`;
  return { ...u, orgs: await db.q`SELECT o.id,o.name,o.suspended,m.role FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=${q.user} ORDER BY o.name` };
}
async function confirm(db, q) {
  const pw = q.raw('password');
  await count(db, q.user);
  const u = await db.one`SELECT pw FROM users WHERE id=${q.user}`;
  if (pw.length > 200 || !await verify(pw, u.pw)) throw new Stop(403, '지금 비밀번호가 맞지 않습니다.');
  await db.x`UPDATE users SET fails=0 WHERE id=${q.user}`;
}
export async function changePassword(db, q) {
  const next = readNew(q, 'next');
  await confirm(db, q);
  const hash = await hashPassword(next), mine = await sha(q.cookie(COOKIE));
  await db.tx(async d => {
    await d.x`UPDATE users SET pw=${hash} WHERE id=${q.user}`;
    await d.x`DELETE FROM sessions WHERE user_id=${q.user} AND hash<>${mine}`;       // 다른 기기는 모두 로그아웃
    await audit(d, '회원', q.user, '비밀번호 변경', '', q.ip);
  });
}
// 탈퇴: 개인 일정과 이메일을 바로 지운다. 공동 일정은 조직의 것이므로 남는다
export async function leave(db, q) {
  await confirm(db, q);
  await db.tx(async d => {
    const alone = await d.one`SELECT o.name FROM members m JOIN orgs o ON o.id=m.org_id WHERE m.user_id=${q.user} AND m.role='owner' AND NOT EXISTS (SELECT 1 FROM members x WHERE x.org_id=m.org_id AND x.role='owner' AND x.user_id<>m.user_id)`;
    if (alone) throw new Stop(409, `'${alone.name}' 조직의 하나뿐인 소유자입니다. 다른 사람을 소유자로 정하거나 조직을 먼저 삭제해 주세요.`);
    for (const c of await d.q`SELECT id FROM calendars WHERE user_id=${q.user}`) await dropCalendar(d, c.id);
    await d.x`DELETE FROM members WHERE user_id=${q.user}`;
    await d.x`DELETE FROM writers WHERE user_id=${q.user}`;
    await d.x`DELETE FROM done WHERE user_id=${q.user}`;
    await d.x`DELETE FROM sessions WHERE user_id=${q.user}`;
    await d.x`DELETE FROM inquiries WHERE user_id=${q.user}`;
    await d.x`UPDATE users SET email=NULL, name='탈퇴한 회원', pw=NULL, deleted=${now()} WHERE id=${q.user}`;
    await audit(d, '회원', q.user, '탈퇴', '', q.ip);
  });
  q.setCookie(COOKIE, '', 0);
}
