// N07 관리자 (우리 직원용) - 주소는 /api/staff/...
// 고객의 일정 제목과 메모를 꺼내는 길을 아예 만들지 않는다. 직원의 조회와 변경은 모두 기록한다
import { Stop, unix, now } from './N03_data.js';
import { audit } from './N08_log.js';
import { token, sha, hashPassword, verify, readEmail, readNew, guard, sameCode } from './N01_auth.js';

const COOKIE = '__Host-staff', ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const log = (d, q, what, target = '') => audit(d, '직원', q.staff, what, target, q.ip);

// ───── 두 단계 인증: 휴대폰 인증 앱이 30초마다 만드는 여섯 자리 ─────
export async function otpAt(key, step) {
  const bits = [...key].map(c => ABC.indexOf(c).toString(2).padStart(5, '0')).join('');
  const k = Uint8Array.from({ length: bits.length >> 3 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2)), n = new Uint8Array(8);
  new DataView(n.buffer).setBigUint64(0, BigInt(step));
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), n)), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, '0');
}
async function checkOtp(key, code, last) {
  const t = Math.floor(unix() / 30);
  for (let s = t - 1; s <= t + 1; s++) if (s > last && await otpAt(key, s) === code) return s;       // 한 번 쓴 번호는 다시 못 쓴다
  return 0;
}

// 첫 직원은 환경 변수 STAFF_SETUP_CODE를 아는 사람만, 직원이 한 명도 없을 때만 만들 수 있다
async function needSetup(db, q) {
  await guard(db, q);
  if (await db.one`SELECT 1 AS n FROM staff LIMIT 1` || !await sameCode(q.str('code', 100, '설치 번호'), q.env.STAFF_SETUP_CODE)) throw new Stop(403, '설치 번호가 맞지 않습니다. Vercel에 적은 STAFF_SETUP_CODE를 확인해 주세요.');
}
async function setup(db, q) {
  await needSetup(db, q);
  const email = readEmail(q), pw = readNew(q, 'password'), key = q.str('key', 32, '인증 키');
  if (!/^[A-Z2-7]{32}$/.test(key)) throw new Stop(400, '인증 키의 모양이 맞지 않습니다.');
  const step = await checkOtp(key, q.str('otp', 6, '인증 번호'), 0);
  if (!step) throw new Stop(403, '인증 앱의 여섯 자리 번호가 맞지 않습니다.');
  const id = 's' + token(12), hash = await hashPassword(pw);
  await db.tx(async d => {
    if (await d.one`SELECT 1 AS n FROM staff LIMIT 1`) throw new Stop(409, '이미 직원이 있습니다.');
    await d.x`INSERT INTO staff(id,email,pw,otp,laststep) VALUES(${id},${email},${hash},${key},${step})`;
  });
  q.staff = id; await log(db, q, '직원 만들기', id); await begin(db, q);
}
async function login(db, q) {
  const email = readEmail(q), pw = q.raw('password'), otp = q.str('otp', 6, '인증 번호');
  await guard(db, q);
  const s = await db.one`SELECT id,pw,otp FROM staff WHERE email=${email}`;
  if (s) await db.tx(async d => {                               // N01과 같이, 계산하기 전에 횟수부터 올린다
    const u = await d.one`SELECT fails,locked FROM staff WHERE id=${s.id}`, wait = '여러 번 틀려 잠시 막았습니다. 10분 뒤 다시 해 주세요.';
    if (Number(u.locked) > unix()) throw new Stop(429, wait);
    if (u.fails >= 5) { await d.x`UPDATE staff SET fails=0,locked=${unix() + 600} WHERE id=${s.id}`; throw new Stop(429, wait, true); }
    await d.x`UPDATE staff SET fails=fails+1 WHERE id=${s.id}`;
  });
  const ok = pw.length <= 200 && await verify(pw, s?.pw), step = ok ? await checkOtp(s.otp, otp, 0) : 0;
  if (!step || !await db.x`UPDATE staff SET fails=0,laststep=${step} WHERE id=${s.id} AND laststep<${step}`) {
    if (s) await audit(db, '직원', s.id, '로그인 실패', '', q.ip);
    throw new Stop(401, '이메일, 비밀번호, 인증 번호 가운데 맞지 않는 것이 있습니다.');
  }
  q.staff = s.id; await log(db, q, '로그인'); await begin(db, q);
}
async function begin(db, q) {
  const t = token(32);
  await db.x`DELETE FROM staff_sessions WHERE expires<${unix()}`;
  await db.x`INSERT INTO staff_sessions VALUES(${await sha(t)},${q.staff},${unix() + 7200})`;       // 직원은 두 시간 뒤 저절로 로그아웃
  q.setCookie(COOKIE, t, 7200);
}

export async function route(db, q) {
  q.P = q.P.slice(1);
  const key = q.method + ' ' + q.P.map((p, i) => i % 2 ? '*' : p).join('/');
  if (key === 'GET hello') return { setup: !await db.one`SELECT 1 AS n FROM staff LIMIT 1` };
  if (key === 'POST key') { await needSetup(db, q); return { key: [...crypto.getRandomValues(new Uint8Array(32))].map(b => ABC[b % 32]).join('') }; }
  if (key === 'POST setup') return setup(db, q);
  if (key === 'POST login') return login(db, q);
  const t = q.cookie(COOKIE), me = t && await db.one`SELECT staff_id FROM staff_sessions WHERE hash=${await sha(t)} AND expires>${unix()}`;
  if (!me) throw new Stop(401, '로그인해 주세요.');
  q.staff = me.staff_id;
  switch (key) {
    case 'POST logout': await db.x`DELETE FROM staff_sessions WHERE hash=${await sha(t)}`; q.setCookie(COOKIE, '', 0); await log(db, q, '로그아웃'); return;
    case 'GET status':
      await log(db, q, '상태 보기');
      return { users: (await db.one`SELECT count(*)::int AS n FROM users WHERE deleted IS NULL`).n, errors: (await db.one`SELECT count(*)::int AS n FROM audit WHERE kind='오류' AND made>${now(-864e5)}`).n };
    case 'GET orgs':
      await log(db, q, '조직 목록 보기');
      return db.q`SELECT o.id,o.name,o.plan,o.suspended,o.created,(SELECT count(*)::int FROM members m WHERE m.org_id=o.id) AS members,(SELECT count(*)::int FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE c.org_id=o.id) AS events FROM orgs o ORDER BY o.created DESC LIMIT 500`;
    case 'PATCH orgs/*':
      if (!await db.x`UPDATE orgs SET suspended=${q.yes('suspended')} WHERE id=${q.at(1)}`) throw new Stop(404, '찾을 수 없습니다.');
      await log(db, q, q.yes('suspended') ? '이용 정지' : '정지 해제', q.at(1)); return;
    case 'GET inquiries':
      await log(db, q, '문의 보기');
      return db.q`SELECT i.id,i.body,i.asked AS at,i.reply,i.replied,u.name,u.email FROM inquiries i JOIN users u ON u.id=i.user_id ORDER BY i.replied IS NOT NULL,i.id DESC LIMIT 300`;
    case 'PATCH inquiries/*':
      if (!/^\d{1,9}$/.test(q.at(1)) || !await db.x`UPDATE inquiries SET reply=${q.str('reply', 2000, '답변')},replied=${now()} WHERE id=${Number(q.at(1))}`) throw new Stop(404, '찾을 수 없습니다.');
      await log(db, q, '문의 답변', q.at(1)); return;
    case 'GET audit':
      await log(db, q, '기록 보기');
      return db.q`SELECT made AS at,kind,who,what,target,ip FROM audit ORDER BY id DESC LIMIT 300`;
  }
  throw new Stop(404, '찾을 수 없습니다.');
}

// ───── 고객의 문의 ─────
export const ask = (db, q) => db.tx(async d => {
  const body = q.str('body', 2000, '문의');
  if ((await d.one`SELECT count(*)::int AS n FROM inquiries WHERE user_id=${q.user} AND replied IS NULL`).n >= 10) throw new Stop(429, '답변을 기다리는 문의가 10건 있습니다.');
  await d.x`INSERT INTO inquiries(user_id,body,asked) VALUES(${q.user},${body},${now()})`;
});
export const myInquiries = (db, q) => db.q`SELECT id,body,asked AS at,reply,replied FROM inquiries WHERE user_id=${q.user} ORDER BY id DESC LIMIT 50`;
