// 두 사람의 화면을 나란히 띄우고, 같은 서버 코드와 데이터베이스에 잇는다
import { make } from '/test/local.js';
const { serve } = await make();
window.serve = serve;
for (const f of document.querySelectorAll('iframe')) f.src = '/index.html';
