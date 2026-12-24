// 화면이 보내는 요청을 바깥 창의 서버 코드에 넘긴다 (시험할 때만 쓴다)
if (parent !== window) window.fetch = async (url, o = {}) => { const a = await parent.serve(window.name, String(url), o); return new Response(JSON.stringify(a.data), { status: a.status }); };
