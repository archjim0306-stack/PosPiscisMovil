// ═══════════════════════════════════════════════════════════════
//  POS Piscis — Service Worker (funciona sin internet)
//  · La app (index.html) se guarda en el teléfono y abre sin conexión.
//  · Firebase, fuentes e íconos también quedan guardados.
//  · Las ventas y cambios los guarda Firestore en el teléfono y los
//    sube solo cuando regresa el internet (este archivo no toca datos).
// ═══════════════════════════════════════════════════════════════
const VERSION = 'piscis-sw-v1';
const APP_CACHE = VERSION + '-app';
const CDN_CACHE = VERSION + '-cdn';

const APP_FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './icon-180.png'];
const FB = 'https://www.gstatic.com/firebasejs/10.12.0/';
const CDN_CORS = [
  FB + 'firebase-app.js',
  FB + 'firebase-firestore.js',
  FB + 'firebase-auth.js',
];
const CDN_OPAQUE = [
  'https://unpkg.com/lucide@latest/dist/umd/lucide.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
];
const FONTS_CSS = 'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=DM+Mono:wght@400;500&family=Playfair+Display:wght@500;600;700&family=Inter:wght@400;500;600;700&family=Roboto:wght@400;500;700&family=Lato:wght@400;700&family=Nunito:wght@400;600;700&family=Poppins:wght@400;500;600;700&family=Montserrat:wght@400;500;600;700&family=Source+Sans+3:wght@400;600;700&family=Raleway:wght@400;600;700&family=Open+Sans:wght@400;600;700&display=swap';

async function guardar(cache, url, mode) {
  try {
    const res = await fetch(url, { mode, cache: 'reload' });
    if (res && (res.ok || res.type === 'opaque')) await cache.put(url, res.clone());
    return res;
  } catch (e) { return null; }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    // Lo indispensable para abrir la app: si falla, no se instala
    await app.addAll(APP_FILES.map(u => new Request(u, { cache: 'reload' })));
    const cdn = await caches.open(CDN_CACHE);
    await Promise.all(CDN_CORS.map(u => guardar(cdn, u, 'cors')));
    await Promise.all(CDN_OPAQUE.map(u => guardar(cdn, u, 'no-cors')));
    // Fuentes: la hoja de estilos y cada archivo de letra que menciona
    const css = await guardar(cdn, FONTS_CSS, 'cors');
    if (css && css.ok) {
      const txt = await css.clone().text();
      const urls = [...new Set((txt.match(/https:\/\/fonts\.gstatic\.com\/[^)'"]+/g) || []))];
      await Promise.all(urls.map(u => guardar(cdn, u, 'cors')));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k)));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.disable(); } catch (e) {} }
    await self.clients.claim();
  })());
});

function esApiDeGoogle(url) {
  // Datos y sesión de Firebase: nunca se interceptan (Firestore maneja su propio modo sin internet)
  if (url.hostname === 'fonts.googleapis.com') return false;
  return url.hostname.endsWith('googleapis.com') || url.hostname.endsWith('firebaseio.com') ||
         url.hostname.endsWith('firebaseapp.com') || url.pathname.includes('/__/auth');
}

function conTiempo(promesa, ms) {
  return new Promise((ok, mal) => {
    const t = setTimeout(() => mal(new Error('timeout')), ms);
    promesa.then(r => { clearTimeout(t); ok(r); }, e => { clearTimeout(t); mal(e); });
  });
}

// La app: primero intenta la versión más nueva; si no hay internet (o tarda), abre la guardada
async function paginaApp(request) {
  const app = await caches.open(APP_CACHE);
  try {
    const res = await conTiempo(fetch(request.url, { cache: 'no-store', credentials: 'same-origin' }), 4000);
    if (res && res.ok) {
      await app.put('./index.html', res.clone());
      await app.put('./', res.clone());
      return res;
    }
    throw new Error('respuesta ' + (res && res.status));
  } catch (e) {
    return (await app.match('./index.html')) || (await app.match('./')) ||
           (await app.match(request, { ignoreSearch: true })) ||
           new Response('<h2 style="font-family:sans-serif;padding:24px">Sin internet. Abre la app una vez con conexión para poder usarla sin internet.</h2>',
                        { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

// Librerías externas: se usa la guardada y se actualiza en segundo plano
async function recursoExterno(event) {
  const request = event.request;
  const cdn = await caches.open(CDN_CACHE);
  const guardado = await cdn.match(request, { ignoreVary: true });
  const red = fetch(request).then(res => {
    if (res && (res.ok || res.type === 'opaque')) cdn.put(request, res.clone());
    return res;
  }).catch(() => null);
  if (guardado) { event.waitUntil(red); return guardado; }
  const res = await red;
  return res || new Response('', { status: 504 });
}

// Archivos propios (íconos, manifest): guardado primero
async function archivoPropio(request) {
  const app = await caches.open(APP_CACHE);
  const guardado = await app.match(request, { ignoreSearch: true });
  if (guardado) return guardado;
  try {
    const res = await fetch(request);
    if (res && res.ok) app.put(request, res.clone());
    return res;
  } catch (e) { return new Response('', { status: 504 }); }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!/^https?:$/.test(url.protocol)) return;
  if (esApiDeGoogle(url)) return;

  const mismoSitio = url.origin === self.location.origin;
  const esPagina = request.mode === 'navigate' ||
    (mismoSitio && (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')));

  if (mismoSitio && url.pathname.endsWith('/sw.js')) return;
  if (esPagina && mismoSitio) { event.respondWith(paginaApp(request)); return; }
  if (mismoSitio) { event.respondWith(archivoPropio(request)); return; }
  event.respondWith(recursoExterno(event));
});

self.addEventListener('message', event => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});
