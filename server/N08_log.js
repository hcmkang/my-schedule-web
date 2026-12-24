// N08 기록 - 일정의 제목이나 메모, 비밀번호는 절대로 기록하지 않는다
import { now } from './N03_data.js';

export const audit = (d, kind, who, what, target, ip) => d.x`INSERT INTO audit(made,kind,who,what,target,ip) VALUES(${now()},${kind},${who},${what},${target},${ip})`;

// 한 줄 기록은 Vercel의 Logs 화면에서 볼 수 있다
export const line = text => console.log(text);
export async function failed(db, e) {
  // 오류 글에는 고객이 적은 값이 섞일 수 있어, 종류와 코드 위치만 남긴다
  console.error('오류', e.name, e.code ?? '', String(e.stack ?? '').split('\n').filter(l => l.trim().startsWith('at ')).slice(0, 6).join(' '));
  try { await audit(db, '오류', '서버', `${e.name} ${e.code ?? ''}`.trim(), '', ''); } catch { }
}
