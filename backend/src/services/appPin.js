// src/services/appPin.js
//
// Código de 4 dígitos ("PIN") de la app de socios: segundo paso después del
// número de socio + DNI.
//
// - El PIN se guarda HASHEADO (scrypt + sal propia + pepper del servidor), nunca en
//   texto plano. Como un PIN de 4 dígitos tiene solo 10.000 combinaciones, el hash solo
//   no alcanza: la protección real es el bloqueo por intentos (ver appRoutes.js).
// - Después de validar número + DNI, el servidor NO entrega la sesión: entrega un
//   "pin_token" de vida corta, firmado con una clave DISTINTA a la de las sesiones, así
//   que no sirve para llamar a ninguna otra ruta de la app. Solo se puede canjear por
//   la sesión real en /app/pin/crear o /app/pin/verificar.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const MAX_INTENTOS = 5;          // errores seguidos antes de bloquear
const BLOQUEO_MINUTOS = 15;      // duración del bloqueo
const PIN_TOKEN_TTL = '10m';     // tiempo para completar el paso del código

function pepper() {
  return process.env.APP_PIN_PEPPER || process.env.JWT_SECRET || '';
}

function scryptAsync(pin, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(`${pin}:${pepper()}`, salt, 32, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashearPin(pin) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(pin), salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verificarPin(pin, almacenado) {
  try {
    const [alg, saltHex, keyHex] = String(almacenado || '').split('$');
    if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
    const esperado = Buffer.from(keyHex, 'hex');
    const calculado = await scryptAsync(String(pin), Buffer.from(saltHex, 'hex'));
    return esperado.length === calculado.length && crypto.timingSafeEqual(esperado, calculado);
  } catch (_) {
    return false;
  }
}

// Devuelve null si el PIN nuevo es aceptable, o un mensaje de error.
function validarPinNuevo(pin, dni) {
  const p = String(pin ?? '');
  if (!/^\d{4}$/.test(p)) return 'El código debe tener exactamente 4 números.';
  if (/^(\d)\1{3}$/.test(p)) return 'Elegí un código menos obvio (no repitas el mismo número).';
  if (p === '1234' || p === '4321' || p === '0123' || p === '3210') {
    return 'Elegí un código menos obvio (no uses una secuencia).';
  }
  const d = String(dni ?? '').replace(/\D/g, '');
  if (d.length >= 4 && p === d.slice(-4)) {
    return 'No uses los últimos 4 números de tu DNI.';
  }
  return null;
}

function claveToken() {
  return `${process.env.JWT_SECRET}:app-pin`;
}

function firmarPinToken(socioId) {
  return jwt.sign({ socioId, typ: 'app-pin' }, claveToken(), { expiresIn: PIN_TOKEN_TTL });
}

// Devuelve el socioId, o null si el token es inválido / venció.
function leerPinToken(token) {
  try {
    const p = jwt.verify(String(token || ''), claveToken());
    return p && p.typ === 'app-pin' && p.socioId ? String(p.socioId) : null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  MAX_INTENTOS,
  BLOQUEO_MINUTOS,
  hashearPin,
  verificarPin,
  validarPinNuevo,
  firmarPinToken,
  leerPinToken,
};
