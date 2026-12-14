// Cloudflare Pages Function：代理高公局開放資料（解決瀏覽器 CORS）
// /freeway/history/motc20/VDLive.xml → https://tisvcloud.freeway.gov.tw/history/motc20/VDLive.xml
const ALLOWED = /^history\/motc20\/(VD|VDLive|CCTV)\.xml$/;

export async function onRequestGet({ params }) {
  const path = [].concat(params.path || []).join('/');
  if (!ALLOWED.test(path)) return new Response('Not allowed', { status: 403 });
  const ttl = path.endsWith('VDLive.xml') ? 50 : 6 * 3600;
  const res = await fetch(`https://tisvcloud.freeway.gov.tw/${path}`, {
    cf: { cacheTtl: ttl, cacheEverything: true },
  });
  return new Response(res.body, {
    status: res.status,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': `public, max-age=${Math.min(ttl, 60)}`,
    },
  });
}
