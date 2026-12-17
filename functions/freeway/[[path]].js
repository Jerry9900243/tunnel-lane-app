// Cloudflare Pages Function：代理高公局開放資料（解決瀏覽器 CORS）
// /freeway/history/motc20/VDLive.xml → https://tisvcloud.freeway.gov.tw/history/motc20/VDLive.xml
// 車道偵測器、監視器清單、路段速限、路段旅行時間，以及 1968 即時事件（事故／施工／散落物）
const ALLOWED = /^(history\/motc20\/(VD|VDLive|CCTV|Section|CMS|CMSLive|LiveTraffic)\.xml|(xml|history)\/1min_incident_data_1968\.xml)$/;

export async function onRequestGet({ params }) {
  const path = [].concat(params.path || []).join('/');
  if (!ALLOWED.test(path)) return new Response('Not allowed', { status: 403 });
  const ttl = path.endsWith('VDLive.xml') || path.endsWith('CMSLive.xml') || path.endsWith('LiveTraffic.xml') || path.includes('incident') ? 50 : 6 * 3600;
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
