// Cloudflare Pages Function：代理高公局 CCTV 串流（http 串流在 https 網頁會被擋）
// /cctv?url=<高公局串流網址>
export async function onRequestGet({ request }) {
  const target = new URL(request.url).searchParams.get('url');
  let u;
  try { u = new URL(target); } catch { return new Response('Bad url', { status: 400 }); }
  if (!/(^|\.)freeway\.gov\.tw$/.test(u.hostname)) return new Response('Not allowed', { status: 403 });
  const res = await fetch(u.toString(), { signal: request.signal });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'Content-Type': res.headers.get('content-type') || 'multipart/x-mixed-replace',
      'Cache-Control': 'no-store',
    },
  });
}
