// src/services/notificacionesService.js
// ✅ NUEVO: lógica compartida de armado de destino + envío de una notificación
// (push FCM y/o WhatsApp), extraída de notificacionesRoutes.js para poder
// reutilizarla tanto en el envío inmediato (POST /:clubId/notificaciones)
// como en el worker de notificaciones programadas
// (notificacionesProgramadasWorker.js). No cambia ningún comportamiento
// existente: es el mismo código que ya vivía en notificacionesRoutes.js.
const db = require('../db');
const { initFirebase } = require('../config/firebaseAdmin');
const { enviarPlantillaWhatsapp } = require('./whatsappService');

// ===============================
// Helper: normalizar texto para nombre de topic FCM
// ⚠️ Esta función debe dar EXACTAMENTE el mismo resultado que
// normalizeForTopic() en push_service.dart (lado app). Si se
// cambia una, hay que cambiar la otra, sino los nombres de topic
// no van a coincidir entre backend y app.
// ===============================
function slugForTopic(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // sacar acentos
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

// ===============================
// Helper: validar destino_tipo (mismos criterios que Noticias)
// ===============================
const DESTINO_TIPOS_VALIDOS = new Set([
  'todos',
  'actividad',
  'categoria',
  'anio_nac',
  'cat_anio',
  'act_cat',
  'falta_pago',
]);

function validateDestino({ destino_tipo, destino_valor1, destino_valor2 }) {
  const tipo = destino_tipo || 'todos';

  if (!DESTINO_TIPOS_VALIDOS.has(tipo)) {
    throw new Error('destino_tipo inválido');
  }
  if (tipo === 'actividad' && !destino_valor1) {
    throw new Error('Falta actividad (destino_valor1)');
  }
  if (tipo === 'categoria' && !destino_valor1) {
    throw new Error('Falta categoría (destino_valor1)');
  }
  if (tipo === 'anio_nac' && !destino_valor1) {
    throw new Error('Falta año de nacimiento (destino_valor1)');
  }
  if (tipo === 'cat_anio' && (!destino_valor1 || !destino_valor2)) {
    throw new Error('Falta categoría o año de nacimiento (destino_valor1 / destino_valor2)');
  }
  if (tipo === 'act_cat' && (!destino_valor1 || !destino_valor2)) {
    throw new Error('Falta actividad o categoría (destino_valor1 / destino_valor2)');
  }
}

// ===============================
// Helper: resolver a qué topic/condición de FCM mandar el push
// según el destino elegido en el panel.
// ===============================
function buildFcmTarget(clubId, destino) {
  const tipo = destino?.destino_tipo || 'todos';
  const v1 = destino?.destino_valor1 || null;
  const v2 = destino?.destino_valor2 || null;

  const topicActividad = (act) => `club_${clubId}_act_${slugForTopic(act)}`;
  const topicCategoria = (cat) => `club_${clubId}_cat_${slugForTopic(cat)}`;
  const topicAnio = (anio) => `club_${clubId}_anio_${slugForTopic(anio)}`;
  const topicFaltaPago = () => `club_${clubId}_faltapago`;

  switch (tipo) {
    case 'actividad':
      return { topic: topicActividad(v1) };
    case 'categoria':
      return { topic: topicCategoria(v1) };
    case 'anio_nac':
      return { topic: topicAnio(v1) };
    case 'act_cat':
      return {
        condition: `'${topicActividad(v1)}' in topics && '${topicCategoria(v2)}' in topics`,
      };
    case 'cat_anio':
      return {
        condition: `'${topicCategoria(v1)}' in topics && '${topicAnio(v2)}' in topics`,
      };
    case 'falta_pago':
      return { topic: topicFaltaPago() };
    default:
      return { topic: `club_${clubId}` };
  }
}

// ===============================
// ✅ NUEVO: push de "falta de pago" a los topics personales de cada socio en
// falta, calculado en la base al momento del envío (ver sendPushToClubTopic).
// Devuelve un texto corto para guardar en notificaciones.firebase_message_id.
// ===============================
async function sendPushFaltaPagoPorSocio({ admin, clubId, clubName, titulo, cuerpo, notificacionId, data }) {
  const { sql, params } = buildSociosWhereFromDestino(clubId, data, { incluirSinTelefono: true });
  const rSocios = await db.query(sql, params);
  const socios = rSocios.rows;

  if (!socios.length) return 'porsocio:0/0';

  const titleFinal = clubName
    ? `${String(clubName).trim()} — ${String(titulo ?? '').trim()}`
    : String(titulo ?? '').trim();

  const base = {
    notification: {
      title: String(titleFinal).slice(0, 120),
      body: String(cuerpo ?? '').slice(0, 200),
    },
    data: {
      type: 'notificacion',
      clubId: String(clubId),
      clubNombre: String(clubName ?? ''),
      notificacionId: String(notificacionId),
    },
  };

  let ok = 0;
  for (let i = 0; i < socios.length; i += 500) {
    const lote = socios.slice(i, i + 500).map((s) => ({
      ...base,
      topic: topicSocio(clubId, s.id),
    }));
    const r = await admin.messaging().sendEach(lote);
    ok += r.successCount;
  }

  if (ok === 0) throw new Error('No se pudo enviar el push de falta de pago a ningún socio');
  console.log(`📣 falta_pago por socio: ${ok}/${socios.length} enviados (club ${clubId})`);
  return `porsocio:${ok}/${socios.length}`;
}

// ===============================
// Helper: enviar push al destino elegido
// (todos / actividad / categoría / año / falta de pago / combinaciones)
// ✅ Incluye clubName en el título y en data
// ===============================
async function sendPushToClubTopic({ clubId, clubName, titulo, cuerpo, notificacionId, data }) {
  const admin = initFirebase();
  if (!admin) throw new Error('Firebase no inicializado (faltan FIREBASE_*)');

  // ✅ NUEVO: "falta de pago" por socio (opcional, apagado por defecto).
  // El topic grupal `club_<id>_faltapago` depende de que cada celular tenga
  // bien sincronizado su estado de pago (puede quedar desactualizado: pagó y no
  // volvió a iniciar sesión, o cambió de socio). Con PUSH_FALTA_PAGO_POR_SOCIO=1
  // el estado se calcula en la base AL MOMENTO DEL ENVÍO y se manda al topic
  // personal de cada socio en falta (club_<id>_socio_<socioId>).
  // ⚠️ Solo lo reciben las versiones de la app que ya se suscriben al topic
  // personal (Tienda paso 6). Dejar apagado hasta que la mayoría esté actualizada.
  const porSocio =
    process.env.PUSH_FALTA_PAGO_POR_SOCIO === '1' &&
    (data?.destino_tipo || 'todos') === 'falta_pago';

  if (porSocio) {
    return sendPushFaltaPagoPorSocio({ admin, clubId, clubName, titulo, cuerpo, notificacionId, data });
  }

  const target = buildFcmTarget(clubId, data);

  // ✅ Título con nombre del club
  // Ej: "Club Atlético — Suspensión por lluvia"
  const titleFinal = clubName
    ? `${String(clubName).trim()} — ${String(titulo ?? '').trim()}`
    : String(titulo ?? '').trim();

  // data en FCM debe ser string
  const message = {
    ...target, // { topic: '...' } o { condition: '...' }
    notification: {
      title: String(titleFinal).slice(0, 120),
      body: String(cuerpo ?? '').slice(0, 200),
    },
    data: {
      type: 'notificacion',
      clubId: String(clubId),
      clubNombre: String(clubName ?? ''), // ✅ NUEVO
      notificacionId: String(notificacionId),
    },
    // 🔔 Prioridad alta + identificador de reemplazo: si el celular recibe el mismo aviso por
    // el grupo (topic) Y por su identificador propio, se muestra UNA sola notificación.
    ...opcionesEntrega(notificacionId),
  };

  const messageId = await admin.messaging().send(message);
  return messageId;
}

// ===============================
// 🔔 Opciones de entrega comunes (Android: prioridad alta + tag; iOS: prioridad 10 +
// collapse-id). El tag/collapse-id es el id de la notificación: dos mensajes con el mismo
// id se muestran como uno solo en el celular.
// ===============================
function opcionesEntrega(notificacionId) {
  const id = String(notificacionId ?? '').slice(0, 64);
  return {
    android: {
      priority: 'high',
      notification: id ? { tag: id } : {},
    },
    apns: {
      headers: id
        ? { 'apns-priority': '10', 'apns-collapse-id': id }
        : { 'apns-priority': '10' },
    },
  };
}

// ===============================
// 🔔 Modo de envío de push a la app (variable de entorno PUSH_MODO):
//   topics (default) -> como siempre: un solo envío al grupo del club (topic).
//   ambos            -> grupo del club + envío directo a cada celular registrado.
//   tokens           -> solo envío directo a cada celular registrado.
// ===============================
function pushModo() {
  const m = String(process.env.PUSH_MODO || 'topics').toLowerCase();
  return ['topics', 'ambos', 'tokens'].includes(m) ? m : 'topics';
}

// Errores de Firebase que significan "este celular ya no existe / token inválido".
const TOKEN_INVALIDO = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

// ===============================
// 🔔 Envío directo a los celulares registrados (tabla dispositivos_push) de los socios
// del destino elegido. A diferencia del envío por grupo, Firebase informa el resultado
// de CADA celular: se guarda el resumen en `notificaciones` (push_total / push_ok /
// push_fallidos / push_sin_dispositivo) y se dan de baja los identificadores inválidos.
// ===============================
async function enviarPushPorDispositivos({ clubId, clubName, titulo, cuerpo, notificacionId, data }) {
  const admin = initFirebase();
  if (!admin) throw new Error('Firebase no inicializado (faltan FIREBASE_*)');

  // Mismos destinatarios que el WhatsApp / "falta de pago" por socio (calculado en la base).
  const { sql, params } = buildSociosWhereFromDestino(clubId, data, { incluirSinTelefono: true });

  const rTotal = await db.query(`SELECT COUNT(*)::int AS n FROM (${sql}) x`, params);
  const totalSocios = rTotal.rows[0].n;

  const rDisp = await db.query(
    `SELECT d.id, d.token, d.socio_id
       FROM dispositivos_push d
      WHERE d.club_id = $1
        AND d.activo = true
        AND d.socio_id IN (SELECT x.id FROM (${sql}) x)`,
    params
  );
  const dispositivos = rDisp.rows;
  const sociosConDispositivo = new Set(dispositivos.map((d) => String(d.socio_id))).size;

  const titleFinal = clubName
    ? `${String(clubName).trim()} — ${String(titulo ?? '').trim()}`
    : String(titulo ?? '').trim();

  const base = {
    notification: {
      title: String(titleFinal).slice(0, 120),
      body: String(cuerpo ?? '').slice(0, 200),
    },
    data: {
      type: 'notificacion',
      clubId: String(clubId),
      clubNombre: String(clubName ?? ''),
      notificacionId: String(notificacionId),
    },
    ...opcionesEntrega(notificacionId),
  };

  let ok = 0;
  let fallidos = 0;
  const invalidos = [];
  const errorPorCodigo = {};

  for (let i = 0; i < dispositivos.length; i += 500) {
    const lote = dispositivos.slice(i, i + 500);
    try {
      const r = await admin.messaging().sendEach(lote.map((d) => ({ ...base, token: d.token })));
      r.responses.forEach((resp, idx) => {
        if (resp.success) {
          ok++;
        } else {
          fallidos++;
          const code = resp.error?.code || 'desconocido';
          errorPorCodigo[code] = (errorPorCodigo[code] || 0) + 1;
          if (TOKEN_INVALIDO.has(code)) invalidos.push({ id: lote[idx].id, code });
        }
      });
    } catch (e) {
      // Falla del lote completo (red, credenciales): se cuentan como fallidos sin dar de baja.
      console.error('❌ push por dispositivos (lote):', e.message);
      fallidos += lote.length;
      errorPorCodigo[e.code || 'lote'] = (errorPorCodigo[e.code || 'lote'] || 0) + lote.length;
    }
  }

  // Bajar los identificadores que Firebase dice que ya no sirven
  if (invalidos.length) {
    try {
      await db.query(
        `UPDATE dispositivos_push
            SET activo = false, ultimo_error = 'token invalido', updated_at = NOW()
          WHERE id = ANY($1::uuid[])`,
        [invalidos.map((x) => x.id)]
      );
    } catch (e) {
      console.error('⚠️ no se pudieron dar de baja dispositivos inválidos:', e.message);
    }
  }

  const resumen = {
    totalSocios,
    sociosConDispositivo,
    sinDispositivo: Math.max(0, totalSocios - sociosConDispositivo),
    dispositivos: dispositivos.length,
    ok,
    fallidos,
    invalidosDadosDeBaja: invalidos.length,
    errores: errorPorCodigo,
  };

  try {
    await db.query(
      `UPDATE notificaciones
          SET push_total = $1, push_ok = $2, push_fallidos = $3, push_sin_dispositivo = $4
        WHERE id = $5 AND club_id = $6`,
      [resumen.dispositivos, ok, fallidos, resumen.sinDispositivo, notificacionId, clubId]
    );
  } catch (e) {
    console.error('⚠️ no se pudo guardar el resumen de push (¿falta la migración?):', e.message);
  }

  console.log(
    `📣 push por dispositivos (club ${clubId}): ${ok}/${dispositivos.length} ok, ` +
    `${fallidos} fallidos, ${resumen.sinDispositivo} socios sin dispositivo de ${totalSocios}`
  );
  return resumen;
}

// ===============================
// Mismo criterio de segmentación que buildFcmTarget, pero como WHERE
// SQL sobre socios (para WhatsApp, que no tiene topics de Firebase). Reutiliza
// el mismo CASE de pago_al_dia que ya existe en sociosRoutes.js (GET
// /:clubId/socios) para que "falta_pago" signifique lo mismo
// en el push y en WhatsApp.
// ===============================
function buildSociosWhereFromDestino(clubId, destino, opts = {}) {
  const tipo = destino?.destino_tipo || 'todos';
  const v1 = destino?.destino_valor1 || null;
  const v2 = destino?.destino_valor2 || null;

  // ✅ NUEVO: opts.incluirSinTelefono (solo para estadísticas) devuelve también a los
  // socios activos sin teléfono, para poder contar cuántos no tienen cómo recibir WhatsApp.
  const where = ["s.club_id = $1", "s.activo = true"];
  if (!opts.incluirSinTelefono) {
    where.push("s.telefono IS NOT NULL", "s.telefono <> ''");
  }
  const params = [clubId];
  let p = 2;

  const PAGO_AL_DIA_SQL = `
    CASE
      WHEN s.becado = true THEN true
      WHEN COALESCE(act_dep.modalidad_pago, 'mensual') = 'por_clases' THEN true
      ELSE
        COALESCE((
          SELECT MAX((pm.anio::int * 100) + (pm.mes::int))
          FROM pagos_mensuales pm
          WHERE pm.club_id = s.club_id AND pm.socio_id = s.id
        ), 0) >=
        CASE
          WHEN EXTRACT(DAY FROM CURRENT_DATE)::int <= COALESCE(c.payment_due_day, 31)
          THEN
            CASE
              WHEN EXTRACT(MONTH FROM CURRENT_DATE)::int = 1
              THEN ((EXTRACT(YEAR FROM CURRENT_DATE)::int - 1) * 100) + 12
              ELSE (EXTRACT(YEAR FROM CURRENT_DATE)::int * 100) + (EXTRACT(MONTH FROM CURRENT_DATE)::int - 1)
            END
          ELSE (EXTRACT(YEAR FROM CURRENT_DATE)::int * 100) + EXTRACT(MONTH FROM CURRENT_DATE)::int
        END
    END
  `;

  switch (tipo) {
    case 'actividad':
      where.push(`s.actividad = $${p++}`); params.push(v1); break;
    case 'categoria':
      where.push(`s.categoria = $${p++}`); params.push(v1); break;
    case 'anio_nac':
      where.push(`EXTRACT(YEAR FROM s.fecha_nacimiento) = $${p++}`); params.push(Number(v1)); break;
    case 'act_cat':
      where.push(`s.actividad = $${p++}`); params.push(v1);
      where.push(`s.categoria = $${p++}`); params.push(v2);
      break;
    case 'cat_anio':
      where.push(`s.categoria = $${p++}`); params.push(v1);
      where.push(`EXTRACT(YEAR FROM s.fecha_nacimiento) = $${p++}`); params.push(Number(v2));
      break;
    case 'falta_pago':
      where.push(`NOT (${PAGO_AL_DIA_SQL})`);
      break;
    default:
      break; // 'todos': sin filtro adicional
  }

  const sql = `
    SELECT s.id, s.telefono
    FROM socios s
    LEFT JOIN clubs c ON c.id = s.club_id
    LEFT JOIN actividades act_dep
      ON act_dep.club_id = s.club_id AND act_dep.nombre = s.actividad AND act_dep.activo = true
    WHERE ${where.join(' AND ')}
    ORDER BY s.id
  `;

  return { sql, params };
}

// ===============================
// ✅ NUEVO: envío de la notificación por WhatsApp a los socios del destino.
//  - soloPendientes = true -> saltea a los que ya tienen un envío exitoso
//    (enviado / entregado / leído) para esta notificación. Se usa para reenviar
//    a quienes no la recibieron (ver POST .../reenviar-whatsapp).
//  - Cada socio se procesa por separado: si uno falla (error de Meta, teléfono
//    inválido, error inesperado), se anota y se sigue con el siguiente. Solo se
//    corta el envío si se agota el cupo mensual del club.
// ===============================
async function obtenerDestinatariosPendientes({ clubId, notificacionId, data, soloPendientes }) {
  const { sql, params } = buildSociosWhereFromDestino(clubId, data);
  const rSocios = await db.query(sql, params);

  if (!soloPendientes) return { destinatarios: rSocios.rows, total: rSocios.rowCount };

  const rOk = await db.query(
    `SELECT DISTINCT socio_id FROM whatsapp_mensajes
     WHERE notificacion_id = $1 AND status IN ('enviado','entregado','leido') AND socio_id IS NOT NULL`,
    [notificacionId]
  );
  const yaEnviados = new Set(rOk.rows.map((x) => String(x.socio_id)));
  return {
    destinatarios: rSocios.rows.filter((s) => !yaEnviados.has(String(s.id))),
    total: rSocios.rowCount
  };
}

async function enviarWhatsappNotificacion({ clubId, clubName, noti, data, soloPendientes = false }) {
  const { destinatarios, total } = await obtenerDestinatariosPendientes({
    clubId, notificacionId: noti.id, data, soloPendientes
  });

  let enviados = 0;
  let sinCupo = 0;
  const errores = [];

  for (const s of destinatarios) {
    try {
      const r = await enviarPlantillaWhatsapp({
        clubId,
        socioId: s.id,
        notificacionId: noti.id,
        tipo: 'notificacion',
        telefono: s.telefono,
        templateName: 'notificacion_club',
        parametros: [clubName, noti.titulo, noti.cuerpo]
      });

      if (r.ok) enviados++;
      else if (r.error === 'El club alcanzó su límite mensual de WhatsApp') {
        sinCupo++;
        break; // corta apenas se agota el cupo, no sigue intentando
      } else {
        errores.push({ socioId: s.id, error: r.error || 'Error desconocido' });
      }
    } catch (e) {
      console.error(`❌ WhatsApp notificación ${noti.id} socio ${s.id}:`, e.message);
      errores.push({ socioId: s.id, error: e.message || 'Error inesperado' });
    }
  }

  return { enviados, sinCupo, total, intentados: destinatarios.length, errores };
}

// ===============================
// ✅ NUEVO: detalle del envío por WhatsApp de una notificación (para el Historial)
// ===============================
async function detalleWhatsappNotificacion({ clubId, notificacionId }) {
  const rN = await db.query(
    `SELECT id, titulo, canal, data FROM notificaciones WHERE id = $1 AND club_id = $2`,
    [notificacionId, clubId]
  );
  if (!rN.rowCount) return null;
  const noti = rN.rows[0];

  const conTel = await obtenerDestinatariosPendientes({
    clubId, notificacionId, data: noti.data, soloPendientes: false
  });
  const pend = await obtenerDestinatariosPendientes({
    clubId, notificacionId, data: noti.data, soloPendientes: true
  });

  const { sql: sqlTodos, params: paramsTodos } = buildSociosWhereFromDestino(
    clubId, noti.data, { incluirSinTelefono: true }
  );
  const rTodos = await db.query(sqlTodos, paramsTodos);

  const rEst = await db.query(
    `SELECT status, COUNT(DISTINCT socio_id)::int AS n
     FROM whatsapp_mensajes WHERE notificacion_id = $1 GROUP BY status`,
    [notificacionId]
  );
  const porEstado = {};
  rEst.rows.forEach((x) => { porEstado[x.status] = x.n; });

  return {
    notificacion: { id: noti.id, titulo: noti.titulo, canal: noti.canal },
    destinatarios: rTodos.rowCount,
    sinTelefono: rTodos.rowCount - conTel.total,
    conTelefono: conTel.total,
    porEstado,
    pendientes: pend.destinatarios.length
  };
}

// ===============================
// ✅ NUEVO: arma y ejecuta el envío completo de una notificación
// (insert en `notificaciones` + push FCM y/o WhatsApp, según canal).
// Es el mismo flujo que ya hacía POST /:clubId/notificaciones "en línea";
// se usa tanto ahí como desde el worker de notificaciones programadas.
// ===============================
async function crearYEnviarNotificacion({ clubId, titulo, cuerpo, data, canal }) {
  // ✅ Traer nombre del club (para mostrar en push)
  const rClub = await db.query(`SELECT name FROM clubs WHERE id = $1 LIMIT 1`, [clubId]);
  const clubName = rClub.rowCount ? rClub.rows[0].name : 'Club';

  const canalFinal = ['app', 'whatsapp', 'ambos'].includes(canal) ? canal : 'app';

  // 1) Insertar en DB
  const rIns = await db.query(
    `
    INSERT INTO notificaciones (club_id, titulo, cuerpo, data, canal, activo, created_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, true, NOW(), NOW())
    RETURNING id, club_id, titulo, cuerpo, data, canal, created_at
    `,
    [clubId, titulo.trim(), cuerpo.trim(), data, canalFinal]
  );

  const noti = rIns.rows[0];

  // 2) Enviar push (FCM) — solo si el canal elegido incluye la app
  let messageId = null;
  let pushResumen = null;
  if (canalFinal === 'app' || canalFinal === 'ambos') {
    const modo = pushModo();

    // Envío al grupo del club (topic): como siempre, salvo que el modo sea "tokens".
    if (modo !== 'tokens') {
      messageId = await sendPushToClubTopic({
        clubId,
        clubName,
        titulo: noti.titulo,
        cuerpo: noti.cuerpo,
        notificacionId: noti.id,
        data
      });
    }

    // Envío directo a cada celular registrado (con resultado por celular).
    if (modo !== 'topics') {
      try {
        pushResumen = await enviarPushPorDispositivos({
          clubId,
          clubName,
          titulo: noti.titulo,
          cuerpo: noti.cuerpo,
          notificacionId: noti.id,
          data
        });
        if (modo === 'tokens') messageId = `tokens:${pushResumen.ok}/${pushResumen.dispositivos}`;
      } catch (ePush) {
        console.error('❌ push por dispositivos:', ePush.message);
        if (modo === 'tokens') throw ePush; // en "ambos" el envío al grupo ya salió
      }
    }

    // 3) Guardar metadata de envío
    await db.query(
      `
      UPDATE notificaciones
      SET sent_at = NOW(),
          firebase_message_id = $1,
          updated_at = NOW()
      WHERE id = $2 AND club_id = $3
      `,
      [messageId, noti.id, clubId]
    );
  }

  // 4) Envío por WhatsApp si el canal elegido lo incluye
  let whatsappResumen = null;
  if (canalFinal === 'whatsapp' || canalFinal === 'ambos') {
    // ✅ NUEVO: el envío por WhatsApp ahora vive en enviarWhatsappNotificacion(), que
    // sigue con el resto de los socios aunque uno falle (antes un error inesperado
    // en un solo envío cortaba todos los siguientes sin dejar rastro).
    whatsappResumen = await enviarWhatsappNotificacion({ clubId, clubName, noti, data });

    // Si no se mandó push (canal solo WhatsApp), igual dejamos sent_at
    // seteado para que la notificación no quede como "no enviada".
    if (canalFinal === 'whatsapp') {
      await db.query(
        `UPDATE notificaciones SET sent_at = NOW(), updated_at = NOW() WHERE id = $1 AND club_id = $2`,
        [noti.id, clubId]
      );
    }
  }

  return {
    notificacion: { ...noti, sent_at: new Date().toISOString(), firebase_message_id: messageId },
    whatsappResumen,
    pushResumen,
  };
}

// ===============================
// ✅ NUEVO (Tienda Online, paso 6): notificación push a UN socio puntual,
// no a un topic segmentado del club. Usa un topic personal por socio al
// que la app se suscribe en PushService.syncTopicsForSocio() (ver
// push_service.dart, _topicSocio). Pensado para avisos 1 a 1 como
// "tu reserva fue aceptada/rechazada".
//
// No inserta nada en la tabla `notificaciones` (esa tabla es para los
// avisos masivos que arma el panel, no para estos eventos puntuales del
// flujo de Tienda) ni relanza excepción si el envío falla: un socio que
// todavía no sincronizó el topic (app cerrada, primera vez, etc.) no debe
// hacer fallar la acción del admin (aceptar/rechazar la reserva).
// ===============================
function topicSocio(clubId, socioId) {
  return `club_${clubId}_socio_${socioId}`;
}

async function notificarSocio({ clubId, socioId, titulo, cuerpo, data }) {
  const admin = initFirebase();
  if (!admin) {
    console.warn('⚠ notificarSocio: Firebase no inicializado (faltan FIREBASE_*), no se envía push');
    return { ok: false, error: 'Firebase no inicializado' };
  }

  const topic = topicSocio(clubId, socioId);

  const extraData = {};
  if (data && typeof data === 'object') {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined || v === null) continue;
      extraData[k] = String(v);
    }
  }

  const message = {
    topic,
    notification: {
      title: String(titulo ?? '').slice(0, 120),
      body: String(cuerpo ?? '').slice(0, 200),
    },
    data: {
      ...extraData,
      type: extraData.type || 'notificacion_personal',
      clubId: String(clubId),
      socioId: String(socioId),
    },
  };

  try {
    const messageId = await admin.messaging().send(message);
    return { ok: true, messageId };
  } catch (e) {
    // No debe romper el flujo principal (ej: aceptar/rechazar una reserva
    // de tienda) si el socio todavía no tiene el topic suscripto o falla
    // el envío a Firebase.
    console.warn(`⚠ notificarSocio: no se pudo enviar a ${topic}:`, e.message);
    return { ok: false, error: e.message };
  }
}

module.exports = {
  slugForTopic,
  DESTINO_TIPOS_VALIDOS,
  validateDestino,
  buildFcmTarget,
  sendPushToClubTopic,
  enviarPushPorDispositivos,
  pushModo,
  buildSociosWhereFromDestino,
  crearYEnviarNotificacion,
  enviarWhatsappNotificacion,
  detalleWhatsappNotificacion,
  topicSocio,
  notificarSocio,
};
