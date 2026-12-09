// src/middleware/bloquearClubBaja.js
//
// Cuando un club está en estado "baja" (se marca desde el panel Super Admin),
// sus SOCIOS dejan de poder usar la app: este middleware corta cualquier pedido
// a /app/* hecho con una sesión de socio (token con socioId) de ese club.
//
// - El login nuevo también se bloquea (ver construirSesionApp en appRoutes.js).
// - No toca a los administradores ni a los pedidos sin token (ej: /app/config).
// - Cachea el estado de cada club 30 segundos para no consultar la base en
//   cada pedido; al reactivar el club, el acceso vuelve solo en menos de 1 minuto.
// - Si la consulta a la base falla, deja pasar el pedido (no se bloquea la app
//   por un error transitorio).
const jwt = require('jsonwebtoken');
const db = require('../db');

const TTL_MS = 30 * 1000;
const cache = new Map(); // clubId -> { baja: boolean, t: number }

const MENSAJE_BAJA =
  'El club no se encuentra habilitado en este momento. Comunicate con la administración del club.';

async function clubEnBaja(clubId) {
  const key = String(clubId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL_MS) return hit.baja;
  const r = await db.query('SELECT estado FROM clubs WHERE id = $1 LIMIT 1', [clubId]);
  const baja = r.rows[0]?.estado === 'baja';
  cache.set(key, { baja, t: Date.now() });
  return baja;
}

async function bloquearClubBaja(req, res, next) {
  try {
    if (req.method === 'OPTIONS') return next();
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return next();

    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (e) {
      return next(); // token inválido: lo resuelve requireAuth
    }
    if (!payload || !payload.socioId || !payload.clubId) return next(); // no es sesión de socio

    if (await clubEnBaja(payload.clubId)) {
      return res.status(403).json({ ok: false, code: 'CLUB_BAJA', error: MENSAJE_BAJA });
    }
    return next();
  } catch (e) {
    console.error('⚠ bloquearClubBaja:', e.message);
    return next();
  }
}

module.exports = bloquearClubBaja;
module.exports.MENSAJE_BAJA = MENSAJE_BAJA;
