// Bin Imran - products + orders API.
// Public: GET /api/products, POST /api/orders, GET /api/orders/:id?phone=...
// Admin only (needs ADMIN_PASSWORD secret in Cloudflare): POST /api/products, GET /api/orders, PATCH /api/orders/:id
const CATS = ['Lawn', 'Cotton', 'Embroidered', 'Formal', 'Winter'];
const HEX = /^#[0-9a-f]{6}$/i;
const STATUSES = ['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'];
const ORDER_ID = /^[A-Z0-9]{6,24}$/;
const out = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const num = v => (Number.isFinite(+v) && +v >= 0 ? Math.round(+v) : null);
const digits = v => String(v || '').replace(/\D/g, '');
const genId = () => 'BI' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
const checkAdmin = (req, env) => env.ADMIN_PASSWORD && req.headers.get('x-admin-password') === env.ADMIN_PASSWORD;

function clean(list) {
  if (!Array.isArray(list) || list.length > 500) return null;
  const res = [];
  for (const p of list) {
    const price = num(p.price), oldPrice = num(p.oldPrice || 0);
    if (!p || !Number.isInteger(p.id) || typeof p.name !== 'string' || !p.name.trim() || !CATS.includes(p.cat) || price === null || oldPrice === null) return null;
    const item = {
      id: p.id, name: p.name.trim().slice(0, 120), cat: p.cat, price, oldPrice, isNew: !!p.isNew,
      color: Array.isArray(p.color) && p.color.length === 2 && p.color.every(c => HEX.test(c)) ? p.color : ['#f6a5c0', '#c2185b'],
      desc: String(p.desc || '').slice(0, 500)
    };
    if (p.img && /^(https?:\/\/|images\/)/.test(p.img)) item.img = String(p.img).slice(0, 300);
    res.push(item);
  }
  return res;
}

function cleanOrder(o) {
  if (!o || typeof o !== 'object') return null;
  const name = String(o.name || '').trim().slice(0, 80);
  const phone = digits(o.phone).slice(0, 15);
  const address = String(o.address || '').trim().slice(0, 300);
  const city = String(o.city || '').trim().slice(0, 60);
  const postal = String(o.postal || '').trim().slice(0, 20);
  const payment = String(o.payment || '').trim().slice(0, 40);
  if (!name || phone.length < 7 || !address) return null;
  const items = Array.isArray(o.items) ? o.items.slice(0, 50).map(i => ({
    name: String((i && i.name) || '').slice(0, 120),
    size: String((i && i.size) || '').slice(0, 10),
    qty: Math.max(1, Math.min(99, Math.round(+(i && i.qty)) || 1)),
    price: num(i && i.price) || 0
  })).filter(i => i.name) : [];
  if (!items.length) return null;
  const total = num(o.total);
  if (total === null) return null;
  const id = typeof o.id === 'string' && ORDER_ID.test(o.id) ? o.id : genId();
  return { id, name, phone, address, city, postal, payment, items, total };
}

async function pushIndex(env, id) {
  let idx = [];
  try { idx = JSON.parse(await env.STORE.get('orders_index')) || []; } catch {}
  if (!Array.isArray(idx)) idx = [];
  idx.unshift(id);
  if (idx.length > 300) idx = idx.slice(0, 300);
  await env.STORE.put('orders_index', JSON.stringify(idx));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === '/api/products') {
      if (req.method === 'GET') {
        return new Response((await env.STORE.get('products')) || 'null', { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      if (req.method !== 'POST') return out({ error: 'Method not allowed' }, 405);
      if (!env.ADMIN_PASSWORD) return out({ error: 'ADMIN_PASSWORD is not set in Cloudflare' }, 500);
      if (!checkAdmin(req, env)) return out({ error: 'Wrong password' }, 401);
      let data; try { data = await req.json(); } catch { return out({ error: 'Bad data' }, 400); }
      const list = clean(data);
      if (!list) return out({ error: 'Product data is not valid' }, 400);
      await env.STORE.put('products', JSON.stringify(list));
      return out({ ok: true, count: list.length });
    }

    if (path === '/api/config') {
      if (req.method === 'GET') {
        return new Response((await env.STORE.get('config')) || 'null', { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      if (req.method !== 'POST') return out({ error: 'Method not allowed' }, 405);
      if (!env.ADMIN_PASSWORD) return out({ error: 'ADMIN_PASSWORD is not set in Cloudflare' }, 500);
      if (!checkAdmin(req, env)) return out({ error: 'Wrong password' }, 401);
      let body; try { body = await req.text(); } catch { return out({ error: 'Bad data' }, 400); }
      if (!body || body.length > 4_000_000) return out({ error: 'Data too large or empty' }, 400);
      let parsed; try { parsed = JSON.parse(body); } catch { return out({ error: 'Not valid JSON' }, 400); }
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.products)) return out({ error: 'Config must include a products array' }, 400);
      await env.STORE.put('config', body);
      return out({ ok: true });
    }

    // Serves a single product photo as a real image file (so Facebook/Google
    // feeds can fetch it) even though the admin panel stores photos as data: URIs.
    if (path.startsWith('/img/')) {
      if (req.method !== 'GET') return out({ error: 'Method not allowed' }, 405);
      const id = parseInt(path.slice('/img/'.length), 10);
      const n = parseInt(url.searchParams.get('n') || '0', 10) || 0;
      if (!Number.isInteger(id)) return out({ error: 'Not found' }, 404);
      let cfg; try { cfg = JSON.parse((await env.STORE.get('config')) || 'null'); } catch { cfg = null; }
      const products = cfg && Array.isArray(cfg.products) ? cfg.products : [];
      const p = products.find(x => x.id === id);
      if (!p) return out({ error: 'Not found' }, 404);
      const imgs = Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : []);
      const src = imgs[n] || imgs[0];
      if (!src) return out({ error: 'No image' }, 404);
      if (src.startsWith('data:')) {
        const m = src.match(/^data:([^;]+);base64,([\s\S]*)$/);
        if (!m) return out({ error: 'Bad image data' }, 500);
        const bin = atob(m[2]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Response(bytes, { headers: { 'content-type': m[1], 'cache-control': 'public, max-age=86400' } });
      }
      const target = /^https?:\/\//.test(src) ? src : url.origin + '/' + src.replace(/^\/+/, '');
      return Response.redirect(target, 302);
    }

    // Facebook/Instagram catalog feed (Commerce Manager -> Data Feed -> this URL).
    if (path === '/feed.csv') {
      if (req.method !== 'GET') return out({ error: 'Method not allowed' }, 405);
      let cfg; try { cfg = JSON.parse((await env.STORE.get('config')) || 'null'); } catch { cfg = null; }
      const products = cfg && Array.isArray(cfg.products) ? cfg.products : [];
      const base = url.origin;
      const csv = v => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"';
      const header = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'additional_image_link', 'brand'];
      const rows = [header.map(csv).join(',')];
      for (const p of products) {
        const price = (Number(p.salePrice) > 0 && Number(p.salePrice) < Number(p.price)) ? p.salePrice : p.price;
        const imgs = Array.isArray(p.images) && p.images.length ? p.images : (p.image ? [p.image] : []);
        const mainImg = imgs.length ? base + '/img/' + p.id : '';
        const extra = imgs.slice(1, 5).map((_, i) => base + '/img/' + p.id + '?n=' + (i + 1)).join(',');
        rows.push([
          p.id,
          p.name,
          p.description || p.name,
          'in stock',
          'new',
          Number(price || 0) + ' PKR',
          base + '/#/product/' + p.id,
          mainImg,
          extra,
          'Bin Imran'
        ].map(csv).join(','));
      }
      return new Response(rows.join('\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'public, max-age=1800' } });
    }

    if (path === '/api/login') {
      if (req.method !== 'POST') return out({ error: 'Method not allowed' }, 405);
      if (!env.ADMIN_PASSWORD) return out({ error: 'ADMIN_PASSWORD is not set in Cloudflare' }, 500);
      if (!checkAdmin(req, env)) return out({ error: 'Wrong password' }, 401);
      return out({ ok: true });
    }

    if (path === '/api/orders') {
      if (req.method === 'POST') {
        const body = await req.json().catch(() => null);
        const order = cleanOrder(body);
        if (!order) return out({ error: 'Order data is not valid' }, 400);
        const rec = { date: new Date().toISOString(), status: 'Pending', ...order };
        await env.STORE.put('order:' + rec.id, JSON.stringify(rec));
        await pushIndex(env, rec.id);
        return out({ ok: true, id: rec.id });
      }
      if (req.method === 'GET') {
        if (!env.ADMIN_PASSWORD) return out({ error: 'ADMIN_PASSWORD is not set in Cloudflare' }, 500);
        if (!checkAdmin(req, env)) return out({ error: 'Wrong password' }, 401);
        let idx = []; try { idx = JSON.parse(await env.STORE.get('orders_index')) || []; } catch {}
        if (!Array.isArray(idx)) idx = [];
        const raw = await Promise.all(idx.slice(0, 200).map(id => env.STORE.get('order:' + id)));
        const list = raw.map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
        return out({ orders: list });
      }
      return out({ error: 'Method not allowed' }, 405);
    }

    if (path.startsWith('/api/orders/')) {
      const id = decodeURIComponent(path.slice('/api/orders/'.length)).slice(0, 40);
      if (!id) return out({ error: 'Not found' }, 404);
      if (req.method === 'GET') {
        const raw = await env.STORE.get('order:' + id);
        if (!raw) return out({ error: 'Order not found' }, 404);
        let o; try { o = JSON.parse(raw); } catch { return out({ error: 'Order not found' }, 404); }
        const phoneQ = digits(url.searchParams.get('phone'));
        if (!phoneQ || phoneQ.length < 4 || o.phone.slice(-4) !== phoneQ.slice(-4)) return out({ error: 'Order not found' }, 404);
        return out({ id: o.id, date: o.date, status: o.status, total: o.total, city: o.city, items: o.items.map(i => ({ name: i.name, size: i.size, qty: i.qty })) });
      }
      if (req.method === 'PATCH') {
        if (!env.ADMIN_PASSWORD) return out({ error: 'ADMIN_PASSWORD is not set in Cloudflare' }, 500);
        if (!checkAdmin(req, env)) return out({ error: 'Wrong password' }, 401);
        const raw = await env.STORE.get('order:' + id);
        if (!raw) return out({ error: 'Order not found' }, 404);
        const body = await req.json().catch(() => null);
        if (!body || !STATUSES.includes(body.status)) return out({ error: 'Invalid status' }, 400);
        let o; try { o = JSON.parse(raw); } catch { return out({ error: 'Order not found' }, 404); }
        o.status = body.status; o.statusAt = new Date().toISOString();
        await env.STORE.put('order:' + id, JSON.stringify(o));
        return out({ ok: true });
      }
      return out({ error: 'Method not allowed' }, 405);
    }

    return env.ASSETS.fetch(req);
  }
};
