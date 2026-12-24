// Vercel이 부르는 입구. 요청을 server/ 의 모듈이 읽는 모양으로 바꾸고, 답을 돌려준다
import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { database } from '../server/N03_data.js';
import { handle } from '../server/N03_server.js';

// 데이터베이스 연결. 주소와 비밀번호는 코드에 적지 않고 Vercel의 환경 변수에서 읽는다
let db = null;
if (process.env.DATABASE_URL) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 5000, connectionTimeoutMillis: 10000 });
  attachDatabasePool(pool);
  pool.on('error', () => {});                                // 쉬던 연결이 끊긴 것은 다음 요청에서 새로 잇는다
  db = database(async () => {
    const c = await pool.connect();
    return { run: async (sql, args) => { const r = await c.query(sql, args); return { rows: r.rows ?? [], count: r.rowCount ?? 0 }; }, release: bad => c.release(bad) };
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url), h = request.headers;
    const inside = url.pathname.replace(/^\/api\/?/, '');
    const answer = await handle(db, {
      method: request.method,
      path: inside && inside !== 'index' ? inside : url.searchParams.get('path') ?? '',
      stamp: url.searchParams.get('stamp') ?? '',
      host: h.get('host') ?? url.host, origin: h.get('origin'), mark: h.get('x-schedule'), cookie: h.get('cookie') ?? '',
      ip: (h.get('x-forwarded-for') ?? '').split(',')[0].trim(),   // Vercel이 직접 적는 값이라 고객이 속일 수 없다
      text: request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text(),
      env: process.env
    });
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    for (const c of answer.cookies) headers.append('Set-Cookie', c);
    return new Response(JSON.stringify(answer.data), { status: answer.status, headers });
  }
};
