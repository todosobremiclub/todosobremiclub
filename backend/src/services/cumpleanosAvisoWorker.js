// src/services/cumpleanosAvisoWorker.js
//
// Aviso automático de cumpleaños. Una vez por día (a partir de la hora indicada,
// hora de Argentina) busca los socios activos que cumplen años HOY y, por cada
// club + actividad con al menos un cumpleañero, manda UNA notificación a los
// socios de esa misma actividad:
//
//   "Hay nuevos cumpleaños en el <club>. Ingresá para ver de quién se trata."
//
// - Usa el mismo envío que el panel (crearYEnviarNotificacion), con destino
//   "actividad", así que queda en el historial de Notificaciones y sale por el
//   mismo camino (grupo de la actividad + celular por celular según PUSH_MODO).
// - No repite: la tabla cumples_avisos guarda (club, actividad, día). Se reserva
//   la fila ANTES de enviar; si el envío falla se libera para reintentar en la
//   próxima pasada.
// - Variables de entorno (opcionales):
//     CUMPLES_AVISO=off        -> apaga el aviso automático
//     CUMPLES_AVISO_HORA=9     -> hora de Argentina a partir de la cual sale (0-23, por defecto 9)
// - Si la tabla todavía no existe (falta correr la migración), no hace nada.
const db = require('../db');
const { crearYEnviarNotificacion } = require('./notificacionesService');

const TZ = 'America/Argentina/Buenos_Aires';
let corriendo = false;

function horaActualArgentina() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour: 'numeric', hourCycle: 'h23'
  }).formatToParts(new Date());
  return Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
}

function horaConfigurada() {
  const h = Number(process.env.CUMPLES_AVISO_HORA ?? 9);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 9;
}

function armarTextos(clubName) {
  return {
    titulo: '🎂 Nuevos cumpleaños',
    cuerpo: `Hay nuevos cumpleaños en el ${clubName}. Ingresá para ver de quién se trata.`
  };
}

async function procesarAvisosCumpleanos() {
  if (corriendo) return 0;
  if (String(process.env.CUMPLES_AVISO || '').toLowerCase() === 'off') return 0;
  if (horaActualArgentina() < horaConfigurada()) return 0;

  corriendo = true;
  let enviados = 0;
  try {
    const r = await db.query(
      `
      SELECT s.club_id, s.actividad, COUNT(*)::int AS n,
             (NOW() AT TIME ZONE '${TZ}')::date AS hoy
        FROM socios s
       WHERE s.activo = true
         AND NOT EXISTS (SELECT 1 FROM clubs c WHERE c.id = s.club_id AND c.estado = 'baja')
         AND s.fecha_nacimiento IS NOT NULL
         AND COALESCE(TRIM(s.actividad), '') <> ''
         AND EXTRACT(MONTH FROM s.fecha_nacimiento) = EXTRACT(MONTH FROM (NOW() AT TIME ZONE '${TZ}'))
         AND EXTRACT(DAY   FROM s.fecha_nacimiento) = EXTRACT(DAY   FROM (NOW() AT TIME ZONE '${TZ}'))
       GROUP BY s.club_id, s.actividad
      `
    );
    if (!r.rowCount) return 0;

    const nombres = new Map();
    for (const g of r.rows) {
      const key = String(g.club_id);
      if (!nombres.has(key)) {
        const rc = await db.query('SELECT name FROM clubs WHERE id = $1 LIMIT 1', [g.club_id]);
        nombres.set(key, rc.rows[0]?.name || 'club');
      }
      const clubName = nombres.get(key);

      // Reservar (club, actividad, día): si ya existe, ya se avisó hoy.
      const claim = await db.query(
        `INSERT INTO cumples_avisos (club_id, actividad, fecha, cantidad)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (club_id, actividad, fecha) DO NOTHING
         RETURNING 1`,
        [g.club_id, g.actividad, g.hoy, g.n]
      );
      if (!claim.rowCount) continue;

      try {
        const { titulo, cuerpo } = armarTextos(clubName);
        const out = await crearYEnviarNotificacion({
          clubId: g.club_id,
          titulo,
          cuerpo,
          canal: 'app',
          data: {
            type: 'cumpleanos',
            auto: 'cumpleanos',
            destino_tipo: 'actividad',
            destino_valor1: g.actividad
          }
        });
        await db.query(
          `UPDATE cumples_avisos SET notificacion_id = $4
            WHERE club_id = $1 AND actividad = $2 AND fecha = $3`,
          [g.club_id, g.actividad, g.hoy, String(out?.notificacion?.id ?? '')]
        );
        enviados++;
        console.log(`🎂 Aviso de cumpleaños enviado: club ${g.club_id} · ${g.actividad} (${g.n})`);
      } catch (e) {
        console.error(`❌ Aviso de cumpleaños (club ${g.club_id} · ${g.actividad}):`, e.message);
        // liberar la reserva para reintentar en la próxima pasada
        await db.query(
          'DELETE FROM cumples_avisos WHERE club_id = $1 AND actividad = $2 AND fecha = $3',
          [g.club_id, g.actividad, g.hoy]
        ).catch(() => {});
      }
    }
    return enviados;
  } catch (e) {
    // 42P01 = todavía no se corrió la migración: no ensuciamos el log
    if (e && e.code === '42P01') return 0;
    console.error('❌ Worker aviso de cumpleaños:', e.message);
    return 0;
  } finally {
    corriendo = false;
  }
}

module.exports = { procesarAvisosCumpleanos, armarTextos };
