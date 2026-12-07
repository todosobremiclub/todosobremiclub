const express = require('express');
const db = require('../db');
const { avisarPendienteAdmins } = require('../services/avisoAdminsService');
const { uploadImageBuffer } = require('../utils/uploadToFirebase');

const router = express.Router();

const { crearLimitador } = require('../middleware/rateLimit');
// ✅ SEGURIDAD: formulario público de alta/actualización (sin login).
// Enviar: 10 por 10 minutos por IP. Consultar opciones: 60 por 10 minutos por IP.
const limitarApply = crearLimitador({
  nombre: 'public-apply',
  ventanaMs: 10 * 60 * 1000,
  max: 10,
  mensaje: 'Enviaste varias solicitudes seguidas. Probá de nuevo en unos minutos.'
});
const limitarApplyOptions = crearLimitador({
  nombre: 'public-apply-options',
  ventanaMs: 10 * 60 * 1000,
  max: 60
});

// Texto libre que viene de una persona externa: sin caracteres de control ni < >,
// espacios normalizados y largo acotado (defensa contra HTML/scripts en los datos).
function norm(v) {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

// Solo aceptamos fotos reales jpg/png/webp (se valida el contenido, no solo lo que dice el cliente).
function detectarImagen(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}
function onlyDigits(v) { return String(v ?? '').replace(/\D+/g, ''); }

function parseInputDateToISO(value) {
  if (!value) return null;

  // input type="date" → "YYYY-MM-DD"
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }

  // Date real
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const yyyy = value.getFullYear();
    const mm = String(value.getMonth() + 1).padStart(2, '0');
    const dd = String(value.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  return null;
}

async function validateClubToken(clubId, token) {
  const r = await db.query(
    `SELECT id, apply_token FROM clubs WHERE id = $1 LIMIT 1`,
    [clubId]
  );
  if (!r.rowCount) return false;
  return String(r.rows[0].apply_token || '') === String(token || '');
}

// GET /public/club/:clubId/apply/options?t=TOKEN
router.get('/club/:clubId/apply/options', limitarApplyOptions, async (req, res) => {
  try {
    const { clubId } = req.params;
    const token = req.query.t;

    const ok = await validateClubToken(clubId, token);
    if (!ok) return res.status(403).json({ ok: false, error: 'Token inválido' });

    const [rActs, rCats, rActsAdic] = await Promise.all([
      db.query(`SELECT nombre FROM actividades WHERE club_id=$1 AND activo=true ORDER BY nombre ASC`, [clubId]),
      db.query(`SELECT nombre FROM categorias_deportivas WHERE club_id=$1 AND activo=true ORDER BY nombre ASC`, [clubId]),
      // ✅ NUEVO: actividades adicionales del club, para el select opcional del formulario público
      db.query(`SELECT nombre FROM actividades_adicionales WHERE club_id=$1 AND activo=true ORDER BY nombre ASC`, [clubId])
    ]);

const rClub = await db.query(
  `
  SELECT
    id,
    name,
    logo_url,
    color_primary,
    color_secondary,
    color_accent
  FROM clubs
  WHERE id = $1
  LIMIT 1
  `,
  [clubId]
);

const club = rClub.rowCount ? rClub.rows[0] : null;

    return res.json({
  ok: true,
  club: club ? {
    id: club.id,
    name: club.name,
    logo_url: club.logo_url,
    color_primary: club.color_primary,
    color_secondary: club.color_secondary,
    color_accent: club.color_accent
  } : null,
  actividades: (rActs.rows || []).map(x => x.nombre).filter(Boolean),
  categorias: (rCats.rows || []).map(x => x.nombre).filter(Boolean),
  actividadesAdicionales: (rActsAdic.rows || []).map(x => x.nombre).filter(Boolean), // ✅ NUEVO
});
  } catch (e) {
    console.error('❌ options apply', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /public/club/:clubId/apply?t=TOKEN
// body alta: { nombre, apellido, dni, actividad, categoria, telefono, direccion, fecha_nacimiento, foto_base64?, foto_mimetype?, tipo? }
// body foto: { dni, foto_base64, foto_mimetype, tipo:'foto' }
router.post('/club/:clubId/apply', limitarApply, async (req, res) => {
  try {
    const { clubId } = req.params;
    const token = req.query.t;

    const ok = await validateClubToken(clubId, token);
    if (!ok) return res.status(403).json({ ok: false, error: 'Token inválido' });

    const {
  nombre, apellido, dni, actividad, categoria,
  telefono, email, direccion, fecha_nacimiento,
  foto_base64, foto_mimetype,
  tipo,
  actividad_adicional, // ✅ NUEVO, opcional
  ciudad, provincia, // ✅ NUEVO, opcionales
  obra_social, obra_social_numero // ✅ NUEVO, opcionales (alfanumérico)
} = req.body ?? {};

    // ✅ tipoFinal SIEMPRE al principio (evita "Cannot access before initialization")
    // Nota: es "let" porque más abajo, si el DNI ya pertenece a un socio existente,
    // una postulación de tipo 'alta' se reconvierte en 'actualizacion'.
    let tipoFinal =
      String(tipo ?? 'alta').trim().toLowerCase() === 'foto'
        ? 'foto'
        : 'alta';

    const dniNorm = onlyDigits(dni);

    // =========================
    // Validación por tipo
    // =========================
    if (tipoFinal === 'foto') {
      if (!dniNorm || !foto_base64 || !foto_mimetype) {
        return res.status(400).json({
          ok: false,
          error: 'Para actualizar foto debés indicar DNI y una foto.'
        });
      }
    } else {
      // alta normal
      if (!nombre || !apellido || !dniNorm || !actividad || !categoria || !fecha_nacimiento) {
        return res.status(400).json({ ok: false, error: 'Faltan campos obligatorios' });
      }
    }

if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
  return res.status(400).json({
    ok: false,
    error: 'Mail inválido'
  });
}

    // =========================
    // Fecha nacimiento SOLO para alta
    // =========================
    let fnISO = null;
    if (tipoFinal === 'alta') {
      fnISO = parseInputDateToISO(fecha_nacimiento);
      if (!fnISO) {
        return res.status(400).json({ ok: false, error: 'fecha_nacimiento inválida' });
      }
    }

    // =========================
    // Validar socio existente (se usa para modo foto y para evitar duplicado en alta)
    // =========================
    // Traemos también actividad/categoria/fecha_nacimiento para cumplir NOT NULL en pendientes cuando tipo='foto'
    const rSoc = await db.query(
      `SELECT id, nombre, apellido, actividad, categoria, fecha_nacimiento, telefono, direccion,
              ciudad, provincia, obra_social, obra_social_numero
       FROM socios
       WHERE club_id=$1 AND dni=$2
       LIMIT 1`,
      [clubId, dniNorm]
    );

    if (tipoFinal === 'foto') {
      if (!rSoc.rowCount) {
        return res.status(404).json({
          ok: false,
          error: 'No existe un socio con ese DNI en el club.'
        });
      }
    } else {
      // alta normal: si el DNI ya pertenece a un socio del club, en lugar de
      // rechazar la postulación la convertimos en una solicitud de
      // ACTUALIZACIÓN DE DATOS (el admin la verá en Pendientes y decidirá).
      if (rSoc.rowCount) {
        tipoFinal = 'actualizacion';
      }
    }

    // =========================
    // Evitar duplicado de pendientes por DNI + tipo
    // =========================
    const rPen = await db.query(
      `SELECT 1
       FROM socios_pendientes
       WHERE club_id=$1 AND dni=$2 AND estado='pendiente' AND tipo=$3
       LIMIT 1`,
      [clubId, dniNorm, tipoFinal]
    );

    if (rPen.rowCount) {
      return res.status(409).json({ ok: false, error: 'Ya hay una solicitud pendiente para ese DNI' });
    }

    // =========================
    // Subir foto (obligatoria en modo foto, opcional en alta)
    // =========================
    let foto_url = null;
    if (foto_base64 && foto_mimetype) {
      const buffer = Buffer.from(String(foto_base64), 'base64');
      const mimeReal = detectarImagen(buffer);
      if (!mimeReal || buffer.length > 4 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: 'La foto debe ser una imagen JPG, PNG o WEBP de hasta 4 MB.' });
      }
      const up = await uploadImageBuffer({
        buffer,
        mimetype: mimeReal,
        originalname: 'postulacion.jpg',
        folder: `clubs/${clubId}/postulaciones`
      });
      foto_url = up.url;
    }

    // =========================
    // Insertar en pendientes (incluye tipo)
    // IMPORTANTÍSIMO: para tipo='foto' NO podemos enviar actividad/categoria null si la tabla es NOT NULL.
    // Entonces tomamos actividad/categoria/fecha_nacimiento del socio existente.
    // Para tipo='actualizacion' SÍ guardamos los datos NUEVOS tal como los cargó
    // el socio (caen en la misma rama que 'alta' en los ternarios de abajo), para
    // que el admin pueda compararlos contra los datos actuales en la pantalla de Pendientes.
    // =========================
    const socioRow = rSoc.rowCount ? rSoc.rows[0] : null;

    const nombreFinal = (tipoFinal === 'foto') ? (socioRow?.nombre ?? null) : norm(nombre);
    const apellidoFinal = (tipoFinal === 'foto') ? (socioRow?.apellido ?? null) : norm(apellido);

    const actividadFinal = (tipoFinal === 'foto')
      ? (socioRow?.actividad ?? 'Actualización foto')
      : norm(actividad);

    const categoriaFinal = (tipoFinal === 'foto')
      ? (socioRow?.categoria ?? 'Actualización foto')
      : norm(categoria);

    const telefonoFinal = (tipoFinal === 'foto')
      ? (socioRow?.telefono ?? null)
      : (telefono ? norm(telefono) : null);

    const direccionFinal = (tipoFinal === 'foto')
      ? (socioRow?.direccion ?? null)
      : (direccion ? norm(direccion) : null);

    // ✅ NUEVO: ciudad/provincia opcionales (no aplican en modo 'foto')
    const ciudadFinal = (tipoFinal === 'foto')
      ? (socioRow?.ciudad ?? null)
      : (ciudad ? norm(ciudad) : null);

    const provinciaFinal = (tipoFinal === 'foto')
      ? (socioRow?.provincia ?? null)
      : (provincia ? norm(provincia) : null);

    const fechaNacFinal = (tipoFinal === 'foto')
      ? (socioRow?.fecha_nacimiento ?? null)
      : fnISO;

    // ✅ NUEVO: actividad adicional opcional (no aplica en modo 'foto')
    const actividadAdicionalFinal = (tipoFinal === 'foto')
      ? null
      : (norm(actividad_adicional) || null);

    // ✅ NUEVO: obra social/prepaga y número opcionales (no aplican en modo 'foto')
    const obraSocialFinal = (tipoFinal === 'foto')
      ? (socioRow?.obra_social ?? null)
      : (obra_social ? norm(obra_social) : null);

    const obraSocialNumeroFinal = (tipoFinal === 'foto')
      ? (socioRow?.obra_social_numero ?? null)
      : (obra_social_numero ? norm(obra_social_numero) : null);

    const r = await db.query(
      `
      INSERT INTO socios_pendientes
  (club_id, nombre, apellido, dni, actividad, actividad_adicional, categoria, telefono, email, direccion, ciudad, provincia, fecha_nacimiento, obra_social, obra_social_numero, foto_url, tipo, estado, created_at, updated_at)
VALUES
  ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'pendiente', now(), now())
      RETURNING id
      `,
      [
  clubId,
  nombreFinal,
  apellidoFinal,
  dniNorm,
  actividadFinal,
  actividadAdicionalFinal,
  categoriaFinal,
  telefonoFinal,
  email ? norm(email) : null,
  direccionFinal,
  ciudadFinal,
  provinciaFinal,
  fechaNacFinal,
  obraSocialFinal,
  obraSocialNumeroFinal,
  foto_url,
  tipoFinal
]
    );

    // Aviso por mail a los admin del club (best-effort, no bloquea la respuesta)
    avisarPendienteAdmins({
      clubId,
      tipo: tipoFinal,
      detalles: [
        ['Nombre', `${nombreFinal ?? ''} ${apellidoFinal ?? ''}`.trim()],
        ['DNI', dniNorm],
        ['Actividad', tipoFinal === 'foto' ? null : actividadFinal],
        ['Categoría', tipoFinal === 'foto' ? null : categoriaFinal],
        ['Teléfono', telefonoFinal],
        ['Email', email ? norm(email) : null]
      ]
    });

    return res.json({ ok: true, id: r.rows[0].id });
  } catch (e) {
    console.error('❌ apply post', e);
    return res.status(500).json({ ok: false, error: 'Error interno' });
  }
});

module.exports = router;