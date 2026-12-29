// src/routes/appRoutes.js
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { avisarPendienteAdmins } = require('../services/avisoAdminsService');
const requireAuth = require('../middleware/requireAuth');
const { crearLimitador } = require('../middleware/rateLimit');
const { firmarQr, QR_TTL_SEG } = require('../services/accesoQr');
const appPin = require('../services/appPin'); // 🔒 NUEVO: código de 4 dígitos (segundo paso del login)

// ✅ SEGURIDAD: login de la app de socios (número + DNI): 10 intentos FALLIDOS cada
// 15 minutos por IP. Los ingresos correctos no cuentan, así que usar la app no gasta intentos.
const limitarLoginApp = crearLimitador({
  nombre: 'app-login',
  ventanaMs: 15 * 60 * 1000,
  max: 10,
  contarSoloFallos: true,
  mensaje: 'Demasiados intentos. Esperá unos minutos y volvé a probar.'
});

// 🔒 NUEVO: pedidos al paso del código de 4 dígitos: 20 intentos FALLIDOS cada 15 minutos
// por IP (además del bloqueo por socio, que es el que realmente frena el adivinado).
const limitarPinApp = crearLimitador({
  nombre: 'app-pin',
  ventanaMs: 15 * 60 * 1000,
  max: 20,
  contarSoloFallos: true,
  mensaje: 'Demasiados intentos. Esperá unos minutos y volvé a probar.'
});
const router = express.Router();

// ✅ CORS simple para Flutter Web (sin instalar cors)
// (permite llamadas desde http://localhost:xxxx)
router.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Helpers
function onlyDigits(v) {
  return String(v ?? '').replace(/\D+/g, '');
}

function ymToString(ym) {
  const y = Math.floor(ym / 100);
  const m = ym % 100;
  return `${y}-${String(m).padStart(2, '0')}`;
}

// ======================================================
// ✅ NUEVO: emisión del token + payload de sesión de la app a partir de
// una fila de `socios` ya resuelta (no vuelve a pedir DNI). Se extrajo de
// POST /app/login para poder reutilizarla también en
// POST /app/socios/cambiar (ver "Cambiar de socio", más abajo), que arma
// una sesión nueva para otro socio relacionado sin pedir credenciales.
// Lanza un Error si falta JWT_SECRET o si el club no existe, para que el
// caller lo capture con su propio try/catch.
// ======================================================
async function construirSesionApp(socio) {
  const clubId = socio.club_id;

  // Registrar que el socio se logueó en la app (para el reporte de Socios logueados)
  try {
    await db.query(
      `UPDATE socios SET ultimo_login_app = NOW() WHERE id = $1`,
      [socio.id]
    );
  } catch (eLogin) {
    console.error('⚠️ No se pudo registrar ultimo_login_app:', eLogin);
  }

  // Traer club (para theme dinámico + transferencias)
  const rClub = await db.query(
    `
    SELECT
      id,
      name,
      logo_url,
      color_primary,
      color_secondary,
      color_accent,
      instagram_url,
      payment_due_day,
      transferencia_habilitada,
      transferencia_cvu,
      transferencia_alias,
      transferencia_titular,
      tienda_habilitada,
      espacios_habilitado,
      estado

    FROM clubs
    WHERE id = $1
    LIMIT 1
    `,
    [clubId]
  );

  if (rClub.rowCount === 0) {
    const err = new Error('Club no encontrado');
    err.status = 404;
    throw err;
  }

  const club = rClub.rows[0];

  // ✅ NUEVO: club dado de baja desde el Super Admin -> los socios no pueden ingresar
  if (club.estado === 'baja') {
    const err = new Error('El club no se encuentra habilitado en este momento. Comunicate con la administración del club.');
    err.status = 403;
    throw err;
  }

  // Último pago (convertido a índice de meses para comparar correctamente)
  // Ejemplo: 2026-03 => idx = 2026*12 + 3
  const rUlt = await db.query(
    `
    SELECT
      MAX( (anio::int * 12) + (mes::int) ) AS ultimo_idx,
      MAX( (anio::int * 100) + (mes::int) ) AS ultimo_ym
    FROM pagos_mensuales
    WHERE socio_id = $1 AND club_id = $2
    `,
    [socio.id, clubId]
  );

  const ultimoIdx = rUlt.rows?.[0]?.ultimo_idx
    ? Number(rUlt.rows[0].ultimo_idx)
    : null;
  const ultimoYM = rUlt.rows?.[0]?.ultimo_ym
    ? Number(rUlt.rows[0].ultimo_ym)
    : null;

  const now = new Date();
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1; // 1-12
  const curDay = now.getDate();

  const ultimo_pago = ultimoYM ? ymToString(ultimoYM) : null;

  const paymentDueDay = Number(rClub.rows?.[0]?.payment_due_day ?? 31);

  // período exigido según fecha actual y corte del club
  let requiredYear = curYear;
  let requiredMonth = curMonth;

  if (curDay <= paymentDueDay) {
    requiredMonth = curMonth - 1;
    if (requiredMonth === 0) {
      requiredMonth = 12;
      requiredYear = curYear - 1;
    }
  }

  const requiredIdx = requiredYear * 12 + requiredMonth;

  // becado = siempre al día
  const al_dia = socio.becado === true
    ? true
    : (ultimoIdx ? (ultimoIdx >= requiredIdx) : false);

  // Emitir token APP (JWT)
  if (!process.env.JWT_SECRET) {
    const err = new Error('Falta JWT_SECRET en el servidor');
    err.status = 500;
    throw err;
  }

  const token = jwt.sign(
    {
      socioId: socio.id,
      clubId: clubId,
      numero_socio: socio.numero_socio
    },
    process.env.JWT_SECRET,
    { expiresIn: '30d' }
  );

  return {
    token,
    socio: {
      id: socio.id,
      club_id: clubId,
      numero: socio.numero_socio,
      dni: socio.dni,
      nombre: socio.nombre,
      apellido: socio.apellido,
      actividad: socio.actividad,
      categoria: socio.categoria,
      fecha_nacimiento: socio.fecha_nacimiento,
      fecha_ingreso: socio.fecha_ingreso,
      foto_url: socio.foto_url,
      ultimo_pago,
      al_dia
    },
    club: {
      id: club.id,
      nombre: club.name,
      logo_url: club.logo_url,
      color_primary: club.color_primary,
      color_secondary: club.color_secondary,
      color_accent: club.color_accent,
      instagram_url: club.instagram_url,

      transferencia_habilitada: club.transferencia_habilitada,
      transferencia_cvu: club.transferencia_cvu,
      transferencia_alias: club.transferencia_alias,
      transferencia_titular: club.transferencia_titular,
      tienda_habilitada: club.tienda_habilitada,
      espacios_habilitado: club.espacios_habilitado === true
    }
  };
}

const SOCIO_SELECT_COLS = `
    id,
    club_id,
    numero_socio,
    dni,
    nombre,
    apellido,
    actividad,
    categoria,
    fecha_nacimiento,
    fecha_ingreso,
    foto_url,
    activo,
    becado
`;

/**
 * POST /app/login
 * body: { numero, dni }
 * Devuelve: { ok, token, socio, club }
 */
router.post('/login', limitarLoginApp, async (req, res) => {
  try {
    const numeroRaw = req.body?.numero;
    const dniRaw = req.body?.dni;

    const numero = Number(String(numeroRaw ?? '').trim());
    const dni = onlyDigits(dniRaw);

    if (!numero || !dni) {
      return res.status(400).json({ ok: false, error: 'Faltan número o DNI' });
    }

    // 1) Buscar socio (multiclub) por numero + dni
    const rSocio = await db.query(
      `SELECT ${SOCIO_SELECT_COLS}
      FROM socios
      WHERE numero_socio = $1
        AND dni = $2
      LIMIT 1`,
      [numero, dni]
    );

    if (rSocio.rowCount === 0) {
      return res.status(401).json({ ok: false, error: 'Credenciales incorrectas' });
    }

    const socio = rSocio.rows[0];

    if (!socio.activo) {
      return res.status(403).json({ ok: false, error: 'Socio inactivo' });
    }

    // 🔒 NUEVO: segundo paso con código de 4 dígitos.
    // - APP_PIN_REQUERIDO=1  -> SIEMPRE se exige (las versiones viejas de la app, que no
    //   conocen este paso, dejan de poder ingresar: hay que subir también el build mínimo).
    // - Sin esa variable (período de transición) -> solo se exige a las versiones nuevas
    //   de la app, que avisan con pin_soportado=true. Las viejas siguen entrando como antes.
    const exigirPin =
      process.env.APP_PIN_REQUERIDO === '1' || req.body?.pin_soportado === true;

    if (exigirPin) {
      const rPin = await db.query(
        `SELECT (app_pin_hash IS NOT NULL) AS pin_configurado FROM socios WHERE id = $1`,
        [socio.id]
      );
      return res.json({
        ok: true,
        requiere_pin: true,
        pin_configurado: rPin.rows[0]?.pin_configurado === true,
        pin_token: appPin.firmarPinToken(socio.id),
        socio_nombre: `${socio.nombre || ''}`.trim()
      });
    }

    const sesion = await construirSesionApp(socio);
    return res.json({ ok: true, ...sesion });
  } catch (e) {
    console.error('❌ /app/login error:', e);
    return res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

// ======================================================
// 🔒 NUEVO: código de 4 dígitos de la app (segundo paso del login)
//
// POST /app/pin/crear     body: { pin_token, pin }  -> primer ingreso: el socio crea su código
// POST /app/pin/verificar body: { pin_token, pin }  -> ingresos siguientes: valida el código
//
// Las dos devuelven la sesión completa ({ ok, token, socio, club }), igual que /app/login
// antes de este cambio. El pin_token lo entrega /app/login tras validar número + DNI.
// ======================================================
async function socioDesdePinToken(req, res) {
  const socioId = appPin.leerPinToken(req.body?.pin_token);
  if (!socioId) {
    res.status(401).json({
      ok: false,
      vencido: true,
      error: 'Tu ingreso venció. Volvé a escribir tu número de socio y DNI.'
    });
    return null;
  }

  const r = await db.query(
    `SELECT ${SOCIO_SELECT_COLS} FROM socios WHERE id = $1 LIMIT 1`,
    [socioId]
  );
  if (!r.rowCount) {
    res.status(401).json({ ok: false, vencido: true, error: 'Credenciales incorrectas' });
    return null;
  }
  if (!r.rows[0].activo) {
    res.status(403).json({ ok: false, error: 'Socio inactivo' });
    return null;
  }
  return r.rows[0];
}

router.post('/pin/crear', limitarPinApp, async (req, res) => {
  try {
    const socio = await socioDesdePinToken(req, res);
    if (!socio) return;

    const pin = String(req.body?.pin ?? '');
    const errPin = appPin.validarPinNuevo(pin, socio.dni);
    if (errPin) return res.status(400).json({ ok: false, error: errPin });

    const hash = await appPin.hashearPin(pin);

    // Solo se puede crear si todavía no tiene (el reseteo lo hace el club desde el panel).
    const u = await db.query(
      `UPDATE socios
          SET app_pin_hash = $2,
              app_pin_creado_at = NOW(),
              app_pin_intentos = 0,
              app_pin_bloqueado_hasta = NULL
        WHERE id = $1 AND app_pin_hash IS NULL
        RETURNING id`,
      [socio.id, hash]
    );
    if (!u.rowCount) {
      return res.status(409).json({
        ok: false,
        error: 'Ya tenés un código creado. Ingresalo para continuar.'
      });
    }

    const sesion = await construirSesionApp(socio);
    return res.json({ ok: true, ...sesion });
  } catch (e) {
    console.error('❌ /app/pin/crear error:', e);
    return res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

router.post('/pin/verificar', limitarPinApp, async (req, res) => {
  try {
    const socio = await socioDesdePinToken(req, res);
    if (!socio) return;

    const pin = String(req.body?.pin ?? '');
    if (!/^\d{4}$/.test(pin)) {
      return res.status(400).json({ ok: false, error: 'El código debe tener 4 números.' });
    }

    // 1) "Reservar" un intento ANTES de comparar. Es una sola sentencia atómica, así que
    //    aunque lleguen muchos pedidos en paralelo, solo pasan MAX_INTENTOS por bloqueo.
    //    Si el bloqueo anterior ya venció, el contador arranca de nuevo en 1.
    const reserva = await db.query(
      `UPDATE socios SET
          app_pin_intentos = CASE
            WHEN app_pin_bloqueado_hasta IS NOT NULL AND app_pin_bloqueado_hasta <= NOW() THEN 1
            ELSE app_pin_intentos + 1 END,
          app_pin_bloqueado_hasta = CASE
            WHEN app_pin_bloqueado_hasta IS NOT NULL AND app_pin_bloqueado_hasta <= NOW() THEN NULL
            ELSE app_pin_bloqueado_hasta END
        WHERE id = $1
          AND app_pin_hash IS NOT NULL
          AND (app_pin_bloqueado_hasta IS NULL OR app_pin_bloqueado_hasta <= NOW())
          AND (app_pin_bloqueado_hasta IS NOT NULL OR app_pin_intentos < $2)
        RETURNING app_pin_hash, app_pin_intentos`,
      [socio.id, appPin.MAX_INTENTOS]
    );

    if (!reserva.rowCount) {
      // No se pudo reservar: o no tiene código, o está bloqueado.
      const est = await db.query(
        `SELECT (app_pin_hash IS NOT NULL) AS tiene,
                GREATEST(0, CEIL(EXTRACT(EPOCH FROM (app_pin_bloqueado_hasta - NOW()))))::int AS seg
           FROM socios WHERE id = $1`,
        [socio.id]
      );
      if (!est.rows[0]?.tiene) {
        return res.status(409).json({
          ok: false,
          necesita_crear: true,
          error: 'Todavía no creaste tu código.'
        });
      }
      const seg = est.rows[0]?.seg || appPin.BLOQUEO_MINUTOS * 60;
      const min = Math.max(1, Math.ceil(seg / 60));
      return res.status(423).json({
        ok: false,
        bloqueado: true,
        retry_after_seg: seg,
        error: `Demasiados intentos. Tu código está bloqueado por ${min} minuto${min === 1 ? '' : 's'}. Si lo olvidaste, pedile al club que lo reinicie.`
      });
    }

    const { app_pin_hash: hash, app_pin_intentos: intentos } = reserva.rows[0];
    const ok = await appPin.verificarPin(pin, hash);

    if (!ok) {
      let restantes = appPin.MAX_INTENTOS - intentos;
      if (restantes <= 0) {
        // Último intento permitido: bloquea.
        await db.query(
          `UPDATE socios
              SET app_pin_bloqueado_hasta = NOW() + ($2 || ' minutes')::interval
            WHERE id = $1`,
          [socio.id, String(appPin.BLOQUEO_MINUTOS)]
        );
        return res.status(423).json({
          ok: false,
          bloqueado: true,
          retry_after_seg: appPin.BLOQUEO_MINUTOS * 60,
          error: `Código incorrecto. Tu código quedó bloqueado por ${appPin.BLOQUEO_MINUTOS} minutos. Si lo olvidaste, pedile al club que lo reinicie.`
        });
      }
      return res.status(401).json({
        ok: false,
        intentos_restantes: restantes,
        error: `Código incorrecto. Te quedan ${restantes} intento${restantes === 1 ? '' : 's'}.`
      });
    }

    // 2) Correcto: se limpia el contador y se entrega la sesión.
    await db.query(
      `UPDATE socios SET app_pin_intentos = 0, app_pin_bloqueado_hasta = NULL WHERE id = $1`,
      [socio.id]
    );

    const sesion = await construirSesionApp(socio);
    return res.json({ ok: true, ...sesion });
  } catch (e) {
    console.error('❌ /app/pin/verificar error:', e);
    return res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

// ======================================================
// ✅ NUEVO: "Cambiar de socio" sin salir de la app.
//
// GET /app/socios-relacionados
// Devuelve los socios que el socio logueado puede "ver" sin volver a
// loguearse: los de su mismo Grupo Familiar (jefe + miembros,
// grupos_familiares/grupos_familiares_miembros) y los relacionados a mano
// desde el panel admin (socios_relaciones_manuales — ver migración
// 2026-10-02). Se devuelven combinados y sin duplicados.
// ======================================================
router.get('/socios-relacionados', requireAuth, async (req, res) => {
  try {
    const clubId = req.user?.clubId || req.user?.club_id || null;
    const socioId = req.user?.socioId || req.user?.socio_id || null;

    if (!clubId || !socioId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }

    const r = await db.query(
      `
      SELECT DISTINCT s.id, s.numero_socio, s.nombre, s.apellido, s.foto_url, s.activo
      FROM socios s
      WHERE s.club_id = $1
        AND s.id <> $2
        AND s.activo = true
        AND (
          -- mismo Grupo Familiar que el socio logueado (como jefe o como miembro)
          s.id IN (
            SELECT gfm.socio_id
            FROM grupos_familiares_miembros gfm
            JOIN grupos_familiares gf ON gf.id = gfm.grupo_familiar_id
            WHERE gf.activo = true AND gf.club_id = $1
              AND (
                gf.jefe_socio_id = $2
                OR gf.id IN (
                  SELECT gfm2.grupo_familiar_id FROM grupos_familiares_miembros gfm2 WHERE gfm2.socio_id = $2
                )
              )
          )
          OR s.id IN (
            SELECT gf.jefe_socio_id
            FROM grupos_familiares gf
            WHERE gf.activo = true AND gf.club_id = $1
              AND gf.id IN (
                SELECT gfm3.grupo_familiar_id FROM grupos_familiares_miembros gfm3 WHERE gfm3.socio_id = $2
              )
          )
          -- relacionado a mano desde el panel admin
          OR s.id IN (
            SELECT srm.socio_relacionado_id
            FROM socios_relaciones_manuales srm
            WHERE srm.club_id = $1 AND srm.socio_id = $2
          )
        )
      ORDER BY s.apellido ASC, s.nombre ASC
      `,
      [clubId, socioId]
    );

    return res.json({
      ok: true,
      socios: r.rows.map((s) => ({
        id: s.id,
        numero: s.numero_socio,
        nombre: s.nombre,
        apellido: s.apellido,
        foto_url: s.foto_url
      }))
    });
  } catch (e) {
    console.error('❌ GET /app/socios-relacionados error:', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ======================================================
// POST /app/socios/cambiar
// body: { socio_id }
// El socio logueado elige otro socio relacionado (Grupo Familiar o manual)
// y recibe una sesión nueva para ese socio, SIN pedir DNI. Reutiliza
// construirSesionApp (misma forma de respuesta que /app/login) para que
// la app pueda guardarla con el mismo código que usa tras el login normal.
//
// Importante: el destino SIEMPRE se valida de nuevo contra la base (no se
// confía en que el socio_id recibido venga de la lista que la app mostró),
// con la misma condición de "relacionado" que usa GET /socios-relacionados.
// ======================================================
router.post('/socios/cambiar', requireAuth, async (req, res) => {
  try {
    const clubId = req.user?.clubId || req.user?.club_id || null;
    const socioIdActual = req.user?.socioId || req.user?.socio_id || null;
    const socioIdDestino = String(req.body?.socio_id || '').trim();

    if (!clubId || !socioIdActual) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }
    if (!socioIdDestino) {
      return res.status(400).json({ ok: false, error: 'Falta socio_id' });
    }
    if (socioIdDestino === String(socioIdActual)) {
      return res.status(400).json({ ok: false, error: 'Ya estás viendo a ese socio' });
    }

    const rDestino = await db.query(
      `
      SELECT ${SOCIO_SELECT_COLS}
      FROM socios s
      WHERE s.id = $2
        AND s.club_id = $1
        AND (
          s.id IN (
            SELECT gfm.socio_id
            FROM grupos_familiares_miembros gfm
            JOIN grupos_familiares gf ON gf.id = gfm.grupo_familiar_id
            WHERE gf.activo = true AND gf.club_id = $1
              AND (
                gf.jefe_socio_id = $3
                OR gf.id IN (
                  SELECT gfm2.grupo_familiar_id FROM grupos_familiares_miembros gfm2 WHERE gfm2.socio_id = $3
                )
              )
          )
          OR s.id IN (
            SELECT gf.jefe_socio_id
            FROM grupos_familiares gf
            WHERE gf.activo = true AND gf.club_id = $1
              AND gf.id IN (
                SELECT gfm3.grupo_familiar_id FROM grupos_familiares_miembros gfm3 WHERE gfm3.socio_id = $3
              )
          )
          OR s.id IN (
            SELECT srm.socio_relacionado_id
            FROM socios_relaciones_manuales srm
            WHERE srm.club_id = $1 AND srm.socio_id = $3
          )
        )
      LIMIT 1
      `,
      [clubId, socioIdDestino, socioIdActual]
    );

    if (rDestino.rowCount === 0) {
      return res.status(403).json({ ok: false, error: 'Ese socio no está relacionado con tu cuenta' });
    }

    const destino = rDestino.rows[0];
    if (!destino.activo) {
      return res.status(403).json({ ok: false, error: 'Ese socio está inactivo' });
    }

    const sesion = await construirSesionApp(destino);
    return res.json({ ok: true, ...sesion });
  } catch (e) {
    console.error('❌ POST /app/socios/cambiar error:', e);
    return res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

// ======================================================
// POST /app/socios/photo-request
// App: solicitar cambio de foto del socio (queda pendiente para aprobación)
// ======================================================
router.post('/socios/photo-request', requireAuth, async (req, res) => {
  try {
    const clubId =
      req.user?.clubId ||
      req.user?.club_id ||
      req.user?.clubID ||
      null;

    const socioIdToken =
      req.user?.socioId ||
      req.user?.socio_id ||
      req.user?.socioID ||
      null;

    const {
      socio_id,
      foto_base64,
      filename = 'foto.jpg',
      mimetype = 'image/jpeg',
    } = req.body || {};

    if (!clubId || !socioIdToken) {
      return res.status(401).json({
        ok: false,
        error: 'Token inválido para la app',
      });
    }

    if (!socio_id || !foto_base64) {
      return res.status(400).json({
        ok: false,
        error: 'Faltan datos',
      });
    }

    // El socio solo puede pedir cambio de SU propia foto
    if (String(socio_id) !== String(socioIdToken)) {
      return res.status(403).json({
        ok: false,
        error: 'No autorizado para solicitar cambio de foto de otro socio',
      });
    }

    // Buscar socio real
    const rSocio = await db.query(
      `
      SELECT id, nombre, apellido, dni, actividad, categoria, telefono, direccion, fecha_nacimiento
      FROM socios
      WHERE id = $1 AND club_id = $2
      LIMIT 1
      `,
      [socio_id, clubId]
    );

    if (!rSocio.rowCount) {
      return res.status(404).json({
        ok: false,
        error: 'Socio no encontrado',
      });
    }

    const s = rSocio.rows[0];

    // Guardamos la foto como data URL para reutilizar el flujo actual de pendientes tipo "foto"
    const fotoUrl = `data:${mimetype};base64,${foto_base64}`;

    const r = await db.query(
      `
      INSERT INTO socios_pendientes (
        club_id,
        nombre,
        apellido,
        dni,
        actividad,
        categoria,
        telefono,
        direccion,
        fecha_nacimiento,
        foto_url,
        tipo,
        estado
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'foto','pendiente')
      RETURNING id
      `,
      [
        clubId,
        s.nombre,
        s.apellido,
        s.dni,
        s.actividad,
        s.categoria,
        s.telefono,
        s.direccion,
        s.fecha_nacimiento,
        fotoUrl,
      ]
    );

// Aviso por mail a los admin del club (best-effort, no bloquea la respuesta)
    avisarPendienteAdmins({
      clubId,
      tipo: 'foto',
      detalles: [
        ['Socio', `${s.nombre ?? ''} ${s.apellido ?? ''}`.trim()],
        ['DNI', s.dni],
        ['Actividad', s.actividad]
      ]
    });

return res.json({
      ok: true,
      pendiente_id: r.rows[0].id,
      filename,
    });
  } catch (e) {
    console.error('❌ app photo request', e);
    return res.status(500).json({
      ok: false,
      error: e.message || 'Error interno',
    });
  }
});

// ======================================================
// GET /app/asistencias?mes=YYYY-MM
// App: resumen + detalle de asistencias/ausencias del socio
// logueado para el mes indicado (por defecto, el mes actual).
// Además informa si el socio tiene ALGÚN registro histórico
// (en cualquier mes) para que la app decida si muestra o no
// el indicador en el carnet.
// ======================================================
function monthRangeFromYYYYMM(ym) {
  const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const start = `${y}-${String(mo).padStart(2, '0')}-01`;
  const endDate = new Date(y, mo, 1); // primer día del mes siguiente
  const endY = endDate.getFullYear();
  const endM = endDate.getMonth() + 1;
  const endExclusive = `${endY}-${String(endM).padStart(2, '0')}-01`;
  return { start, endExclusive };
}

router.get('/asistencias', requireAuth, async (req, res) => {
  try {
    const clubId =
      req.user?.clubId || req.user?.club_id || req.user?.clubID || null;
    const socioId =
      req.user?.socioId || req.user?.socio_id || req.user?.socioID || null;

    if (!clubId || !socioId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }

    const now = new Date();
    const mesDefault = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const mesParam = String(req.query.mes || mesDefault);

    const range = monthRangeFromYYYYMM(mesParam);
    if (!range) {
      return res.status(400).json({ ok: false, error: 'Parámetro "mes" inválido (usar YYYY-MM)' });
    }

    // ¿Tiene ALGÚN registro histórico (en cualquier mes, no solo el pedido)?
    const rHist = await db.query(
      `
      SELECT EXISTS (
        SELECT 1
        FROM asistencia_detalle ad
        JOIN asistencia_eventos ae ON ae.id = ad.evento_id
        WHERE ad.socio_id = $1 AND ae.club_id = $2
      ) AS existe
      `,
      [socioId, clubId]
    );
    const tieneHistorial = rHist.rows?.[0]?.existe === true;

    // Si nunca tuvo un registro, ni siquiera consultamos el detalle del mes:
    // esto es lo que la app usa para decidir si oculta el indicador del carnet.
    if (!tieneHistorial) {
      return res.json({
        ok: true,
        mes: mesParam,
        tieneHistorial: false,
        resumen: { presentes: 0, ausentes: 0 },
        detalle: [],
      });
    }

    const rDet = await db.query(
      `
      SELECT
        to_char(ae.fecha::date, 'YYYY-MM-DD') AS fecha,
        ae.tipo,
        ae.actividad,
        ae.actividad_adicional,
        ae.categoria,
        ad.presente
      FROM asistencia_detalle ad
      JOIN asistencia_eventos ae ON ae.id = ad.evento_id
      WHERE ad.socio_id = $1
        AND ae.club_id = $2
        AND ae.fecha::date >= $3::date
        AND ae.fecha::date <  $4::date
      ORDER BY ae.fecha ASC
      `,
      [socioId, clubId, range.start, range.endExclusive]
    );

    const detalle = rDet.rows.map((r) => ({
      fecha: r.fecha,
      tipo: r.tipo,
      actividad: r.actividad,
      actividadAdicional: r.actividad_adicional,
      categoria: r.categoria,
      presente: r.presente === true,
    }));

    const presentes = detalle.filter((d) => d.presente).length;
    const ausentes = detalle.length - presentes;

    return res.json({
      ok: true,
      mes: mesParam,
      tieneHistorial: true,
      resumen: { presentes, ausentes },
      detalle,
    });
  } catch (e) {
    console.error('❌ /app/asistencias error:', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ======================================================
// GET /app/config
// Devuelve la versión mínima de build permitida por
// plataforma y el link a la store correspondiente.
// Sin auth: se consulta ANTES de loguearse, en cada
// apertura de la app (ver app.dart, _checkForceUpdate).
//
// Para forzar una actualización: subí el número de
// minBuildAndroid / minBuildIOS al build que acabás de
// publicar. Cualquier instalación con un build MENOR
// queda bloqueada hasta que actualice.
// ======================================================
const APP_MIN_BUILD_ANDROID = 22;
// ⚠️ iOS todavía está en TestFlight (no en la store pública).
// Dejamos el mínimo en 0 (= nunca bloquea) hasta que se apruebe
// la primera versión pública y tengamos la URL real de App Store.
const APP_MIN_BUILD_IOS = 0;

const APP_STORE_URL_ANDROID =
  'https://play.google.com/store/apps/details?id=com.todosobremiclub.app';
// TODO: completar con la URL real una vez publicada en App Store
// (formato: https://apps.apple.com/app/idXXXXXXXXXX)
const APP_STORE_URL_IOS = '';

// ======================================================
// 🔒 GET /app/carnet/qr — token FIRMADO para el QR del carnet (control de acceso).
// El QR ya no lleva datos personales (ni DNI): solo este token de vida corta, que el
// lector valida contra POST /club/:clubId/acceso/verificar. Siempre sale del token de
// sesión del socio (nunca de parámetros del request). La app lo renueva sola.
// ======================================================
router.get('/carnet/qr', requireAuth, async (req, res) => {
  try {
    const socioId = req.user?.socioId || req.user?.socio_id || null;
    const clubId = req.user?.clubId || req.user?.club_id || null;
    if (!socioId || !clubId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }
    const r = await db.query(
      `SELECT activo FROM socios WHERE id = $1 AND club_id = $2 LIMIT 1`,
      [socioId, clubId]
    );
    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'Socio no encontrado' });
    if (r.rows[0].activo === false) return res.status(403).json({ ok: false, error: 'Socio inactivo' });

    return res.json({ ok: true, qr: firmarQr({ socioId, clubId }), expires_in: QR_TTL_SEG });
  } catch (e) {
    console.error('❌ GET /app/carnet/qr', e);
    return res.status(500).json({ ok: false, error: 'Error interno' });
  }
});

// ======================================================
// 🔔 POST /app/dispositivos — la app registra el identificador de push (token FCM) de ESTE
// celular para el socio de la sesión. Permite enviarle avisos directo (y saber cuántos
// llegaron) en vez de depender de que el celular siga suscripto al grupo del club.
// Un mismo celular pertenece a un solo socio a la vez: si cambia de socio o de cuenta,
// se reasigna. club y socio salen siempre del token de sesión.
// body: { token, plataforma?: 'android'|'ios', app_version? }
// ======================================================
router.post('/dispositivos', requireAuth, async (req, res) => {
  try {
    const socioId = req.user?.socioId || req.user?.socio_id || null;
    const clubId = req.user?.clubId || req.user?.club_id || null;
    if (!socioId || !clubId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }

    const token = String(req.body?.token || '').trim();
    if (token.length < 32 || token.length > 4096) {
      return res.status(400).json({ ok: false, error: 'Token de dispositivo inválido' });
    }
    const plataformaRaw = String(req.body?.plataforma || '').toLowerCase();
    const plataforma = ['android', 'ios'].includes(plataformaRaw) ? plataformaRaw : null;
    const appVersion = String(req.body?.app_version || '').trim().slice(0, 20) || null;

    await db.query(
      `INSERT INTO dispositivos_push (club_id, socio_id, token, plataforma, app_version, activo, last_seen_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, true, NOW(), NOW())
       ON CONFLICT (token) DO UPDATE
         SET club_id = EXCLUDED.club_id,
             socio_id = EXCLUDED.socio_id,
             plataforma = COALESCE(EXCLUDED.plataforma, dispositivos_push.plataforma),
             app_version = COALESCE(EXCLUDED.app_version, dispositivos_push.app_version),
             activo = true,
             ultimo_error = NULL,
             last_seen_at = NOW(),
             updated_at = NOW()`,
      [clubId, socioId, token, plataforma, appVersion]
    );

    return res.json({ ok: true });
  } catch (e) {
    console.error('❌ POST /app/dispositivos', e);
    return res.status(500).json({ ok: false, error: 'Error interno' });
  }
});

// POST /app/dispositivos/baja — logout manual: este celular deja de recibir avisos del socio.
// body: { token }
router.post('/dispositivos/baja', requireAuth, async (req, res) => {
  try {
    const socioId = req.user?.socioId || req.user?.socio_id || null;
    if (!socioId) return res.status(401).json({ ok: false, error: 'Token inválido para la app' });

    const token = String(req.body?.token || '').trim();
    if (!token) return res.status(400).json({ ok: false, error: 'Falta el token de dispositivo' });

    await db.query(
      `UPDATE dispositivos_push SET activo = false, updated_at = NOW()
        WHERE token = $1 AND socio_id = $2`,
      [token, socioId]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('❌ POST /app/dispositivos/baja', e);
    return res.status(500).json({ ok: false, error: 'Error interno' });
  }
});

router.get('/config', (req, res) => {
  return res.json({
    ok: true,
    minBuildAndroid: APP_MIN_BUILD_ANDROID,
    minBuildIOS: APP_MIN_BUILD_IOS,
    storeUrlAndroid: APP_STORE_URL_ANDROID,
    storeUrlIOS: APP_STORE_URL_IOS,
  });
});

// ======================================================
// TIENDA ONLINE (app del socio)
// clubId y socioId salen siempre del token (requireAuth), nunca de la URL,
// mismo criterio que /app/asistencias y /app/socios/photo-request.
// ======================================================

// ------------------------------------------------------
// GET /app/tienda/productos
// Catálogo de productos activos del club del socio logueado.
// ------------------------------------------------------
router.get('/tienda/productos', requireAuth, async (req, res) => {
  try {
    const clubId = req.user?.clubId || req.user?.club_id || null;
    if (!clubId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }

    // ✅ Defensivo: si el club no tiene Tienda habilitada, no exponemos el
    // catálogo aunque alguien pegue directo al endpoint.
    const rClub = await db.query(
      `SELECT tienda_habilitada FROM clubs WHERE id = $1 LIMIT 1`,
      [clubId]
    );
    if (!rClub.rowCount || rClub.rows[0].tienda_habilitada !== true) {
      return res.status(403).json({ ok: false, error: 'Este club no tiene Tienda Online habilitada' });
    }

    const r = await db.query(
      `
      SELECT p.id, p.nombre, p.descripcion, p.precio, p.stock,
             p.imagen_url, p.imagen_url_2, p.imagen_url_3,
             p.categoria_id, c.nombre AS categoria_nombre, p.tiene_talles,
             COALESCE(
               (
                 SELECT json_agg(json_build_object('id', t.id, 'talle', t.talle, 'stock', t.stock) ORDER BY t.orden ASC)
                 FROM tienda_producto_talles t
                 WHERE t.producto_id = p.id
               ),
               '[]'
             ) AS talles
      FROM tienda_productos p
      LEFT JOIN tienda_categorias c ON c.id = p.categoria_id
      WHERE p.club_id = $1 AND p.activo = true
      ORDER BY p.nombre ASC
      `,
      [clubId]
    );

    // ✅ NUEVO: hasta 3 fotos por producto — se arma un array "imagenes"
    // (sin huecos) para que la app las muestre tipo carrete.
    const productos = r.rows.map(p => ({
      ...p,
      imagenes: [p.imagen_url, p.imagen_url_2, p.imagen_url_3].filter(Boolean),
    }));

    return res.json({ ok: true, productos });
  } catch (e) {
    console.error('❌ GET /app/tienda/productos', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ------------------------------------------------------
// POST /app/tienda/reservas
// body: { items: [{ producto_id, talle_id?, cantidad }, ...] }
//   (compatibilidad: también acepta el formato viejo de un solo producto
//   { producto_id, talle_id?, cantidad } sin el array "items").
// ✅ El stock se descuenta ACÁ, al momento de reservar (no cuando el admin
// acepta): así dos socios no pueden reservar más unidades de las que hay
// disponibles mientras la reserva está pendiente. Si el admin la rechaza,
// tiendaRoutes.js (endpoint /rechazar) devuelve el stock reservado. Todas
// las líneas del carrito comparten un mismo pedido_id y el admin las
// gestiona juntas (ver claude/tienda-talles-carrito-venta-manual-plan.md).
// ------------------------------------------------------
router.post('/tienda/reservas', requireAuth, async (req, res) => {
  try {
    const clubId = req.user?.clubId || req.user?.club_id || null;
    const socioId = req.user?.socioId || req.user?.socio_id || null;
    if (!clubId || !socioId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }

    const body = req.body || {};
    const items = Array.isArray(body.items) && body.items.length
      ? body.items
      : [{ producto_id: body.producto_id, talle_id: body.talle_id ?? null, cantidad: body.cantidad ?? 1 }];

    if (!items.length || items.some(it => !it?.producto_id)) {
      return res.status(400).json({ ok: false, error: 'Faltan productos en el carrito' });
    }
    // 🔒 Seguridad: tope de líneas por pedido (evita pedidos gigantes que retengan la conexión)
    if (items.length > 30) {
      return res.status(400).json({ ok: false, error: 'El carrito tiene demasiados productos (máximo 30)' });
    }
    for (const it of items) {
      const cantidadNum = Number(it.cantidad);
      if (!Number.isInteger(cantidadNum) || cantidadNum < 1) {
        return res.status(400).json({ ok: false, error: 'Cantidad inválida' });
      }
    }

    await db.query('BEGIN');

    const pedidoId = require('crypto').randomUUID();
    const reservasCreadas = [];
    const lineasAviso = [];

    for (const it of items) {
      const cantidadNum = Number(it.cantidad);

      // FOR UPDATE: bloquea la fila del producto para que dos reservas
      // simultáneas no descuenten stock que ya no está disponible.
      const rProd = await db.query(
        `SELECT id, nombre, activo, stock, tiene_talles FROM tienda_productos WHERE id = $1 AND club_id = $2 FOR UPDATE`,
        [it.producto_id, clubId]
      );
      if (!rProd.rowCount) {
        await db.query('ROLLBACK');
        return res.status(404).json({ ok: false, error: 'Producto no encontrado' });
      }
      const producto = rProd.rows[0];
      if (!producto.activo) {
        await db.query('ROLLBACK');
        return res.status(400).json({ ok: false, error: `"${producto.nombre}" ya no está disponible` });
      }

      let talleNombre = null;
      if (producto.tiene_talles) {
        if (!it.talle_id) {
          await db.query('ROLLBACK');
          return res.status(400).json({ ok: false, error: `Elegí un talle para "${producto.nombre}"` });
        }
        const rTalle = await db.query(
          `SELECT id, talle, stock FROM tienda_producto_talles WHERE id = $1 AND producto_id = $2 FOR UPDATE`,
          [it.talle_id, it.producto_id]
        );
        if (!rTalle.rowCount) {
          await db.query('ROLLBACK');
          return res.status(404).json({ ok: false, error: 'Talle no encontrado' });
        }
        if (rTalle.rows[0].stock < cantidadNum) {
          await db.query('ROLLBACK');
          return res.status(409).json({ ok: false, error: `No hay stock suficiente del talle ${rTalle.rows[0].talle} de "${producto.nombre}" (disponible: ${rTalle.rows[0].stock})` });
        }
        talleNombre = rTalle.rows[0].talle;
        await db.query(`UPDATE tienda_producto_talles SET stock = stock - $1, updated_at = NOW() WHERE id = $2`, [cantidadNum, it.talle_id]);
      } else if (producto.stock < cantidadNum) {
        await db.query('ROLLBACK');
        return res.status(409).json({ ok: false, error: `No hay stock suficiente de "${producto.nombre}" (disponible: ${producto.stock})` });
      }

      await db.query(
        `UPDATE tienda_productos SET stock = stock - $1, updated_at = NOW() WHERE id = $2`,
        [cantidadNum, it.producto_id]
      );

      const r = await db.query(
        `
        INSERT INTO tienda_reservas (club_id, producto_id, socio_id, cantidad, estado, talle_id, talle, pedido_id, origen)
        VALUES ($1, $2, $3, $4, 'pendiente', $5, $6, $7, 'app')
        RETURNING id, club_id, producto_id, socio_id, cantidad, estado, talle_id, talle, pedido_id, created_at
        `,
        [clubId, it.producto_id, socioId, cantidadNum, producto.tiene_talles ? (it.talle_id || null) : null, talleNombre, pedidoId]
      );
      reservasCreadas.push(r.rows[0]);
      lineasAviso.push(`${producto.nombre}${talleNombre ? ` (talle ${talleNombre})` : ''} x${cantidadNum}`);
    }

    await db.query('COMMIT');

    // Aviso por mail a los admin del club (best-effort, no bloquea la respuesta)
    avisarPendienteAdmins({
      clubId,
      socioId,
      tipo: 'reserva_tienda',
      detalles: [['Productos', lineasAviso.join(' · ')]]
    });

    return res.status(201).json({ ok: true, pedido_id: pedidoId, reservas: reservasCreadas });
  } catch (e) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    console.error('❌ POST /app/tienda/reservas', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ------------------------------------------------------
// GET /app/tienda/reservas/mias
// Historial de reservas del socio logueado, más recientes primero. Las
// líneas de un mismo carrito comparten pedido_id — la app las agrupa.
// ------------------------------------------------------
router.get('/tienda/reservas/mias', requireAuth, async (req, res) => {
  try {
    const clubId = req.user?.clubId || req.user?.club_id || null;
    const socioId = req.user?.socioId || req.user?.socio_id || null;
    if (!clubId || !socioId) {
      return res.status(401).json({ ok: false, error: 'Token inválido para la app' });
    }

    const r = await db.query(
      `
      SELECT
        r.id,
        r.pedido_id,
        r.cantidad,
        r.estado,
        r.estado_pago,
        r.talle,
        r.mensaje_admin,
        r.created_at,
        r.gestionada_at,
        p.id AS producto_id,
        p.nombre AS producto_nombre,
        p.precio AS producto_precio,
        p.imagen_url AS producto_imagen_url
      FROM tienda_reservas r
      JOIN tienda_productos p ON p.id = r.producto_id
      WHERE r.socio_id = $1 AND r.club_id = $2
      ORDER BY r.created_at DESC
      `,
      [socioId, clubId]
    );

    return res.json({ ok: true, reservas: r.rows });
  } catch (e) {
    console.error('❌ GET /app/tienda/reservas/mias', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;