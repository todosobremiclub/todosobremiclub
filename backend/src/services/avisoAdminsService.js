// Avisos por correo a los ADMIN de un club cuando un socio genera algo que
// queda "pendiente" de revisión (postulación, actualización de datos, cambio de
// foto, comprobante de transferencia).
//
// - Solo llega a usuarios con rol 'admin' de ESE club (user_clubs.role = 'admin')
//   y activos. El resto de los roles (finanzas, staff, etc.) y el superadmin
//   no reciben nada.
// - Es "best-effort": si el mail falla se loguea el error y NO se rompe la
//   acción del socio. Las funciones nunca lanzan excepciones.
const nodemailer = require('nodemailer');
const db = require('../db');

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getMailTransporter() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
  });
}

// Textos por tipo de pendiente. Editar SOLO acá para cambiar la redacción.
const TIPOS = {
  alta: {
    asunto: 'Nueva postulación de socio',
    titulo: 'Hay una nueva postulación de socio',
    intro: 'Una persona completó el formulario de alta y quedó pendiente de tu aprobación.'
  },
  actualizacion: {
    asunto: 'Solicitud de actualización de datos',
    titulo: 'Un socio pidió actualizar sus datos',
    intro: 'Un socio existente envió datos nuevos. Podés compararlos con los actuales antes de confirmar.'
  },
  foto: {
    asunto: 'Solicitud de cambio de foto',
    titulo: 'Un socio pidió cambiar su foto',
    intro: 'Hay una foto nueva esperando que la apruebes.'
  },
  reserva_tienda: {
    asunto: 'Nuevo pedido en la tienda',
    titulo: 'Un socio hizo un pedido en la tienda',
    intro: 'El pedido quedó pendiente de gestión en la sección Tienda.'
  },
  reserva_espacio: {
    asunto: 'Nueva solicitud de reserva',
    titulo: 'Un socio solicitó una reserva',
    intro: 'La reserva quedó pendiente: hay que aceptarla o rechazarla desde la sección Recursos.'
  },
  transferencia: {
    asunto: 'Comprobante de transferencia para revisar',
    titulo: 'Un socio informó una transferencia',
    intro: 'Subió el comprobante de pago de su cuota y queda pendiente de confirmación.'
  }
};

async function obtenerAdminsDelClub(clubId) {
  // Solo los admin con el aviso habilitado (user_clubs.recibe_avisos_pendientes,
  // se configura por usuario desde el Super Admin). Si la columna todavía no
  // existe (migración sin correr), se mantiene el comportamiento anterior.
  const consulta = (filtroAviso) => db.query(
    `SELECT u.email, u.full_name
       FROM user_clubs uc
       JOIN users u ON u.id = uc.user_id
      WHERE uc.club_id = $1
        AND uc.role = 'admin'
        AND u.is_active = true
        ${filtroAviso}
        AND u.email IS NOT NULL AND u.email <> ''`,
    [clubId]
  );
  let r;
  try {
    r = await consulta('AND COALESCE(uc.recibe_avisos_pendientes, true) = true');
  } catch (e) {
    if (e && e.code === '42703') r = await consulta('');
    else throw e;
  }
  const vistos = new Set();
  return r.rows.filter((u) => {
    const k = String(u.email).trim().toLowerCase();
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

function armarMail({ tipoCfg, clubName, detalles }) {
  const panelUrl = `${process.env.APP_URL || 'https://www.todosobremiclub.com.ar'}/admin.html`;
  const filas = detalles.filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '');

  const text = [
    tipoCfg.titulo + (clubName ? ` · ${clubName}` : ''),
    '',
    tipoCfg.intro,
    '',
    ...filas.map(([k, v]) => `${k}: ${v}`),
    '',
    `Revisalo en el panel (sección Pendientes): ${panelUrl}`
  ].join('\n');

  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#111827;">
  <div style="background:#0a35c9;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0;">
    <div style="font-size:12px;opacity:.85;">${esc(clubName || 'Todo Sobre Mi Club')}</div>
    <div style="font-size:19px;font-weight:700;margin-top:2px;">${esc(tipoCfg.titulo)}</div>
  </div>
  <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 12px 12px;padding:18px 20px;">
    <p style="margin:0 0 14px;">${esc(tipoCfg.intro)}</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      ${filas
        .map(
          ([k, v]) =>
            `<tr><td style="padding:6px 0;color:#6b7280;width:38%;vertical-align:top;">${esc(k)}</td><td style="padding:6px 0;font-weight:600;">${esc(v)}</td></tr>`
        )
        .join('')}
    </table>
    <p style="margin:20px 0 6px;">
      <a href="${esc(panelUrl)}" style="background:#0a35c9;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:700;display:inline-block;">Ir al panel · Pendientes</a>
    </p>
    <p style="margin:14px 0 0;font-size:12px;color:#6b7280;">Este aviso llega solo a los administradores del club.</p>
  </div>
</div>`;

  return { text, html };
}

/**
 * Avisa por mail a los admin del club que hay algo pendiente.
 * @param {object} p
 * @param {string} p.clubId
 * @param {'alta'|'actualizacion'|'foto'|'transferencia'|'reserva_tienda'|'reserva_espacio'} p.tipo
 * @param {string} [p.socioId]  si se pasa, se agregan al mail el nombre y DNI del socio
 * @param {Array<[string,any]>} p.detalles  pares [etiqueta, valor] para mostrar en el mail
 * @returns {Promise<boolean>} true si se envió a al menos un admin. Nunca lanza.
 */
async function avisarPendienteAdmins({ clubId, tipo, detalles = [], socioId = null }) {
  try {
    const tipoCfg = TIPOS[tipo];
    if (!clubId || !tipoCfg) return false;
    if (!process.env.MAIL_USER || !process.env.MAIL_PASS) return false;

    const admins = await obtenerAdminsDelClub(clubId);
    if (!admins.length) return false;

    const rClub = await db.query('SELECT name FROM clubs WHERE id = $1 LIMIT 1', [clubId]);
    const clubName = rClub.rows[0]?.name || '';

    let filasDetalle = detalles;
    if (socioId) {
      const rs = await db.query('SELECT nombre, apellido, dni FROM socios WHERE id = $1 AND club_id = $2 LIMIT 1', [socioId, clubId]);
      const so = rs.rows[0];
      if (so) {
        filasDetalle = [['Socio', `${so.nombre ?? ''} ${so.apellido ?? ''}`.trim()], ['DNI', so.dni], ...detalles];
      }
    }

    const { text, html } = armarMail({ tipoCfg, clubName, detalles: filasDetalle });
    const transporter = getMailTransporter();
    const subject = `${clubName ? `[${clubName}] ` : ''}${tipoCfg.asunto}`;

    const res = await Promise.allSettled(
      admins.map((a) =>
        transporter.sendMail({
          from: `"Todo Sobre Mi Club" <${process.env.MAIL_USER}>`,
          to: a.email,
          subject,
          text,
          html
        })
      )
    );
    res.forEach((x) => {
      if (x.status === 'rejected') console.error('❌ aviso admin pendiente (mail)', x.reason?.message || x.reason);
    });
    return res.some((x) => x.status === 'fulfilled');
  } catch (e) {
    console.error('❌ aviso admin pendiente', e?.message || e);
    return false;
  }
}

module.exports = { avisarPendienteAdmins };
