// 브라우저 안에서 진짜 Postgres(PGlite)를 켜고 서버 코드를 그대로 돌린다. 자료는 창을 닫으면 사라진다
import { PGlite } from 'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.4/dist/index.js';
import { database } from '/server/N03_data.js';
import { handle } from '/server/N03_server.js';

export async function make() {
  const pg = await PGlite.create(), logs = [], state = { trip: null };
  for (const k of ['log', 'error']) { const old = console[k]; console[k] = (...a) => { logs.push(a.join(' ')); old.apply(console, a); }; }
  let last = Promise.resolve();
  const connect = async () => {                              // PGlite는 연결이 하나라 차례로 쓴다
    let release; const before = last; last = new Promise(r => release = r); await before;
    return { release, run: async (sql, args) => { if (state.trip) { const e = state.trip(sql); if (e) throw e; } const r = await pg.query(sql, args); return { rows: r.rows, count: r.affectedRows ?? 0 }; } };
  };
  const db = database(connect), env = { SIGNUP_CODE: 'trial-signup-code', STAFF_SETUP_CODE: 'trial-staff-code' }, jars = {};
  async function serve(who, url, o = {}) {
    const jar = jars[who] ??= {}, u = new URL(url, 'http://test.local'), h = Object.fromEntries(Object.entries(o.headers ?? { 'X-Schedule': '1' }).map(([k, v]) => [k.toLowerCase(), v]));
    const a = await handle(db, { method: o.method ?? 'GET', path: u.pathname.slice(5), stamp: u.searchParams.get('stamp') ?? '', host: 'test.local', origin: h.origin ?? null, mark: h['x-schedule'], cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ip: o.ip ?? '10.0.0.' + who, text: o.body ?? '', env });
    for (const c of a.cookies) { const [k, v] = c.split(';')[0].split('='); jar[k] = v; }
    return JSON.parse(JSON.stringify(a));
  }
  return { serve, db, pg, logs, env, jars, state };
}
