// MOBIX · Calendario de turnos — Worker de Cloudflare
// Guarda los turnos en GitHub sin exponer el token: el token y la clave
// de administrador viven como «secretos» del Worker, no en la página.
//
// Variables del Worker (Settings › Variables and Secrets):
//   GITHUB_TOKEN   (Secret)  token de GitHub con «Contents: Read and write» sobre el repositorio Calendario
//   ADMIN_SECRET   (Secret)  la clave corta con la que entra el administrador
//   ALLOWED_ORIGIN (Text)    https://mobixquillon-oss.github.io

const OWNER = 'mobixquillon-oss';
const REPO = 'Calendario';
const FILE = 'Calendario_MOBIX.json';
const API = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${FILE}`;
const WORKERS = ['camilaF', 'yarisa', 'camila'];

function response(body, status = 200, origin = '') {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Vary': 'Origin'
    }
  });
}

const toBase64 = s => btoa(Array.from(new TextEncoder().encode(s), x => String.fromCharCode(x)).join(''));
const fromBase64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));

// Compara la clave sin revelar por el tiempo de respuesta cuántos caracteres coinciden.
function sameSecret(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// Revisa la clave; si es incorrecta, espera antes de responder para frenar a quien intente adivinarla.
async function authorized(request, env) {
  const supplied = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (supplied && sameSecret(supplied, env.ADMIN_SECRET)) return true;
  await new Promise(r => setTimeout(r, 1500));
  return false;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = origin === env.ALLOWED_ORIGIN ? origin : '';

    if (request.method === 'OPTIONS') {
      return allowed ? response({}, 204, allowed) : response({ error: 'Origen no permitido' }, 403);
    }
    if (origin && !allowed) return response({ error: 'Origen no permitido' }, 403);
    if (!env.GITHUB_TOKEN || !env.ADMIN_SECRET || !env.ALLOWED_ORIGIN) {
      return response({ error: 'Faltan variables del servidor' }, 503, allowed);
    }

    const url = new URL(request.url);

    // Verificar la clave al ingresar como administrador.
    if (url.pathname === '/check') {
      return (await authorized(request, env))
        ? response({ ok: true }, 200, allowed)
        : response({ error: 'Clave incorrecta' }, 401, allowed);
    }
    if (url.pathname !== '/calendar') return response({ error: 'Ruta no encontrada' }, 404, allowed);

    const headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'MOBIX-Calendar'
    };
    const current = await fetch(API + '?t=' + Date.now(), { headers, cache: 'no-store' });
    if (!current.ok && current.status !== 404) {
      return response({ error: 'Error leyendo GitHub: ' + current.status }, 502, allowed);
    }
    const file = current.ok ? await current.json() : null;

    if (request.method === 'GET') {
      try {
        const payload = file ? JSON.parse(fromBase64(file.content)) : { app: 'MOBIX calendario', data: {} };
        // «sha» identifica la versión leída; al guardar se envía de vuelta para detectar cambios simultáneos.
        return response({ ...payload, sha: file ? file.sha : null }, 200, allowed);
      } catch {
        return response({ error: 'JSON inválido' }, 502, allowed);
      }
    }
    if (request.method !== 'PUT') return response({ error: 'Método no permitido' }, 405, allowed);
    if (!(await authorized(request, env))) return response({ error: 'Clave incorrecta' }, 401, allowed);

    let body;
    try { body = await request.json(); } catch { return response({ error: 'JSON inválido' }, 400, allowed); }
    if (body?.app !== 'MOBIX calendario' || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
      return response({ error: 'Formato inválido' }, 400, allowed);
    }
    const valid = /^\d{4}-\d{2}-\d{2}$/;
    if (Object.keys(body.data).length > 2000 || Object.entries(body.data).some(([d, v]) =>
      !valid.test(d) || !v || typeof v !== 'object' ||
      Object.entries(v).some(([k, x]) => !WORKERS.includes(k) || typeof x !== 'boolean'))) {
      return response({ error: 'Turnos inválidos' }, 400, allowed);
    }
    const message = typeof body.message === 'string' && body.message.trim()
      ? body.message.trim().slice(0, 120) : 'Actualizar turnos MOBIX';

    const result = await fetch(API, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        content: toBase64(JSON.stringify({ app: 'MOBIX calendario', data: body.data }, null, 2) + '\n'),
        // Si la página envía la versión que leyó, GitHub rechaza (409) cuando otro equipo guardó entremedio.
        ...(typeof body.sha === 'string' ? { sha: body.sha } : file ? { sha: file.sha } : {})
      })
    });
    if (!result.ok) {
      return response({ error: 'GitHub rechazó el guardado: ' + result.status }, result.status === 409 ? 409 : 502, allowed);
    }
    return response({ ok: true }, 200, allowed);
  }
};
