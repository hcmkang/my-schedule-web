// N03 서버 - 요청을 검사하고 알맞은 모듈에 나누어 준다. Vercel에 매이지 않게 써서 어디서나 시험할 수 있다
import { Stop } from './N03_data.js';
import * as auth from './N01_auth.js';
import * as orgs from './N02_orgs.js';
import * as events from './N04_events.js';
import * as admin from './N07_admin.js';
import { line, failed } from './N08_log.js';

const ROUTES = {
  'POST logout': auth.logout, 'GET me': auth.me, 'POST password': auth.changePassword, 'POST leave': auth.leave,
  'GET export': events.exportMine, 'GET events': events.list, 'POST events': events.create, 'PATCH events/*': events.update, 'DELETE events/*': events.remove, 'PUT events/*/done': events.done,
  'POST orgs': orgs.create, 'GET orgs/*': orgs.get, 'DELETE orgs/*': orgs.remove, 'POST orgs/*/invites': orgs.invite, 'POST join': orgs.join,
  'PATCH orgs/*/members/*': orgs.setRole, 'DELETE orgs/*/members/*': orgs.removeMember, 'POST orgs/*/calendars': orgs.addCalendar, 'DELETE orgs/*/calendars/*': orgs.removeCalendar, 'PUT orgs/*/writers/*': orgs.setWriter,
  'GET inquiries': admin.myInquiries, 'POST inquiries': admin.ask
};

export async function handle(db, r) {
  const start = Date.now(), cookies = [];
  const q = {
    method: r.method, P: r.path.split('/'), stamp: r.stamp, ip: r.ip, env: r.env, body: {}, user: '', staff: '',
    at: i => q.P[i] ?? '',
    str(name, max, label) {
      const s = typeof q.body[name] === 'string' ? q.body[name].trim() : '';
      if (!s) throw new Stop(400, `${label}: 내용을 적어 주세요.`);
      if (s.length > max) throw new Stop(400, `${label}: ${max}자까지 적을 수 있습니다.`);
      return s;
    },
    raw: name => typeof q.body[name] === 'string' ? q.body[name] : '',          // 비밀번호는 앞뒤 빈칸도 그대로 둔다
    yes: name => q.body[name] === true,
    cookie: name => r.cookie.split(/;\s*/).find(c => c.startsWith(name + '='))?.slice(name.length + 1) ?? '',
    setCookie: (name, value, seconds) => cookies.push(`${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`)
  };
  let status = 200, data;
  try {
    if (!db) throw new Stop(503, '데이터베이스가 아직 연결되지 않았습니다.');
    if (!q.P.every(p => /^[A-Za-z0-9_-]{1,64}$/.test(p))) throw new Stop(404, '찾을 수 없습니다.');
    if (q.method !== 'GET') readBody(q, r);
    data = await route(db, q) ?? { ok: true };
  } catch (e) {
    if (e instanceof Stop) { status = e.status; data = { error: e.message }; }
    else { status = 500; data = { error: '서버에서 문제가 생겼습니다. 잠시 뒤 다시 해 주세요.' }; await failed(db, e); }
    cookies.length = 0;
  }
  line(`${status} ${q.method} ${r.path.replace(/[^\w/-]/g, '').slice(0, 200)} ${Date.now() - start}ms ${q.user}${q.staff}`);
  return { status, data, cookies };
}

function readBody(q, r) {
  // 다른 사이트가 고객 몰래 보내는 요청을 막는다
  let from = null; try { from = r.origin && new URL(r.origin).host; } catch { from = '?'; }
  if (r.mark !== '1' || (from && from !== r.host)) throw new Stop(403, '이 앱에서 보낸 요청이 아닙니다.');
  if (r.text.length > 65536) throw new Stop(413, '보낸 내용이 너무 깁니다.');
  if (!r.text) return;
  try { q.body = JSON.parse(r.text); } catch { q.body = null; }
  if (!q.body || typeof q.body !== 'object' || Array.isArray(q.body)) throw new Stop(400, '보낸 내용을 읽지 못했습니다.');
  if (Object.values(q.body).flat(9).some(v => typeof v === 'string' && v.includes('\0'))) throw new Stop(400, '쓸 수 없는 글자가 들어 있습니다.');
}

// 로그인 없이 되는 것은 가입과 로그인뿐이다. 직원용은 따로 확인한다
async function route(db, q) {
  if (q.at(0) === 'staff') return admin.route(db, q);
  const key = q.method + ' ' + q.P.map((p, i) => i % 2 ? '*' : p).join('/');
  if (key === 'POST signup') return auth.signUp(db, q);
  if (key === 'POST login') return auth.login(db, q);
  await auth.need(db, q);
  if (!Object.hasOwn(ROUTES, key)) throw new Stop(404, '찾을 수 없습니다.');
  return ROUTES[key](db, q);
}
