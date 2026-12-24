// N03 데이터베이스 - Postgres에 묻고 저장하는 곳
// 값은 반드시 ${값} 자리로 넘긴다. d.q`... ${값}` 은 값을 명령과 따로 보내므로, 고객이 적은 글이 명령으로 실행되지 않는다

// 고객에게 보여 줄 안내와 함께 일을 멈춘다. keep이면 그때까지 저장한 것(틀린 횟수 등)은 남긴다
export class Stop extends Error { constructor(status, text, keep = false) { super(text); this.status = status; this.keep = keep; } }

export const unix = () => Math.floor(Date.now() / 1000);
export const now = (ms = 0) => new Date(Date.now() + 9 * 3600e3 + ms).toISOString().slice(0, 19).replace('T', ' ');   // 한국 시각

const wrap = c => {
  const run = (s, v) => c.run(s.reduce((a, part, i) => a + '$' + i + part), v);
  return { q: async (s, ...v) => (await run(s, v)).rows, one: async (s, ...v) => (await run(s, v)).rows[0] ?? null, x: async (s, ...v) => (await run(s, v)).count };
};

export function database(connect) {
  let ready = null;
  async function open() {
    ready ??= setup().catch(e => { ready = null; throw e; });
    await ready;
    return connect();
  }
  // 한 번에 끝나는 물음
  const once = kind => async (s, ...v) => { const c = await open(); let bad; try { return await wrap(c)[kind](s, ...v); } catch (e) { bad = !e.code; throw e; } finally { c.release(bad); } };

  // 여러 일을 한 묶음으로 한다. 중간에 문제가 생기면 모두 없던 일이 된다.
  // SERIALIZABLE: 여러 사람이 동시에 눌러도 한 사람씩 차례로 한 것과 같은 결과가 되게 한다. 부딪치면 처음부터 다시 한다
  async function tx(work) {
    for (let n = 0; n < 6; n++) {
      const c = await open();
      let bad = false, stopped = null, out;
      try {
        await c.run('BEGIN ISOLATION LEVEL SERIALIZABLE', []);
        try { out = await work(wrap(c)); } catch (e) { if (!(e instanceof Stop && e.keep)) throw e; stopped = e; }
        await c.run('COMMIT', []);
        if (stopped) throw stopped;
        return out;
      } catch (e) {
        if (e === stopped) throw e;
        try { await c.run('ROLLBACK', []); } catch { bad = true; }
        if (!['40001', '40P01', '23505'].includes(e.code)) throw e;
      } finally { c.release(bad); }
      await new Promise(r => setTimeout(r, Math.random() * 40 * (n + 1)));
    }
    throw new Stop(503, '여러 사람이 동시에 고치고 있습니다. 잠시 뒤 다시 해 주세요.');
  }

  // 자료 표. 처음 한 번만 만든다. 이미 있으면 그대로 둔다
  async function setup() {
    const c = await connect(); let bad = false;
    try {
      if ((await c.run("SELECT to_regclass('public.ip_tries') IS NOT NULL AS ok", [])).rows[0].ok) return;
      await c.run('BEGIN', []);
      await c.run('SELECT pg_advisory_xact_lock(20261225)', []);      // 서버 여러 대가 동시에 만들지 않게
      for (const t of TABLES) await c.run(t, []);
      await c.run('COMMIT', []);
    } catch (e) { bad = true; throw e; } finally { c.release(bad); }
  }
  return { q: once('q'), one: once('one'), x: once('x'), tx };
}

const TABLES = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL, pw TEXT, created TEXT NOT NULL, agreed TEXT, deleted TEXT, fails INTEGER NOT NULL DEFAULT 0, locked BIGINT NOT NULL DEFAULT 0, donerev INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL, suspended BOOLEAN NOT NULL DEFAULT false, created TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS members (org_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, joined TEXT NOT NULL, PRIMARY KEY (org_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, org_id TEXT NOT NULL, role TEXT NOT NULL, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS calendars (id TEXT PRIMARY KEY, user_id TEXT, org_id TEXT, name TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS writers (calendar_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (calendar_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL REFERENCES calendars(id), kind TEXT NOT NULL, title TEXT NOT NULL, "start" TEXT NOT NULL, "end" TEXT NOT NULL, "from" TEXT NOT NULL, "to" TEXT NOT NULL, "repeat" TEXT NOT NULL, "until" TEXT NOT NULL, place TEXT NOT NULL, memo TEXT NOT NULL, days TEXT NOT NULL, skips TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, made_by TEXT NOT NULL, edited_by TEXT NOT NULL, edited_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS done (event_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (event_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS inquiries (id SERIAL PRIMARY KEY, user_id TEXT NOT NULL, body TEXT NOT NULL, asked TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '', replied TEXT)`,
  `CREATE TABLE IF NOT EXISTS staff (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, pw TEXT NOT NULL, otp TEXT NOT NULL, laststep BIGINT NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, locked BIGINT NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS staff_sessions (hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS audit (id SERIAL PRIMARY KEY, made TEXT NOT NULL, kind TEXT NOT NULL, who TEXT NOT NULL, what TEXT NOT NULL, target TEXT NOT NULL, ip TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ev_cal ON events(calendar_id)`,
  `CREATE INDEX IF NOT EXISTS mem_user ON members(user_id)`,
  // 접속·변경 기록은 고치거나 지울 수 없게 데이터베이스가 막는다 (N07, N08)
  `CREATE OR REPLACE FUNCTION audit_keep() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit is append-only'; END $$`,
  `CREATE OR REPLACE TRIGGER audit_keep BEFORE UPDATE OR DELETE OR TRUNCATE ON audit FOR EACH STATEMENT EXECUTE FUNCTION audit_keep()`,
  `CREATE TABLE IF NOT EXISTS ip_tries (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, until BIGINT NOT NULL)`
];
