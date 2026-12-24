// Cloudflare Pages Function：代理交通部公開的省道／快速公路資料（解決瀏覽器 CORS）
const ALLOWED = /^(VD|Live\/VD|CCTV)\/Highway$/;

export async function onRequestGet({ params }) {
  const path = [].concat(params.path || []).join('/');
  if (!ALLOWED.test(path)) return new Response('Not allowed', { status: 403 });
  const ttl = path.startsWith('Live/') ? 50 : 6 * 3600;
  const res = await fetch(`https://traffic.transportdata.tw/MOTC/v2/Road/Traffic/${path}`, { cf: { cacheTtl: ttl, cacheEverything: true } });
  return new Response(res.body, {
    status: res.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${Math.min(ttl, 60)}` },
  });
}
