// src/services/informeMailService.js
// Manda el informe mensual (resumen + PDF adjunto) a los ADMIN del club.
// Solo roles 'admin' activos de ese club. "Best-effort": nunca lanza; si el mail
// falla se loguea y el informe queda igual guardado.
const nodemailer = require('nodemailer');
const db = require('../db');
const { generarPdfInforme, nombrePeriodo } = require('./informePdfService');

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (n) => '$ ' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });

async function adminsDelClub(clubId) {
  const r = await db.query(
    `SELECT u.email FROM user_clubs uc JOIN users u ON u.id = uc.user_id
     WHERE uc.club_id = $1 AND uc.role = 'admin' AND u.is_active = true
       AND u.email IS NOT NULL AND u.email <> ''`,
    [clubId]
  );
  return [...new Set(r.rows.map((x) => String(x.email).trim().toLowerCase()))];
}

function armarHtml(inf) {
  const panelUrl = `${process.env.APP_URL || 'https://www.todosobremiclub.com.ar'}/admin.html`;
  const f = inf.finanzas, m = inf.morosos, s = inf.socios;
  const filas = [];
  if (s) filas.push(['Socios activos', `${s.activos} (${s.altas_mes} alta(s)${s.bajas_mes != null ? `, ${s.bajas_mes} baja(s)` : ''})`]);
  if (f) filas.push(['Cuotas cobradas', money(f.cuotas_cobradas)], ['Resultado del mes', money(f.resultado)]);
  if (m) filas.push(['Deben 2 o más cuotas', m.deben_2_o_mas]);
  const alertas = (inf.alertas || []).slice(0, 5);
  return `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:580px;margin:0 auto;color:#111827;">
  <div style="background:#0a35c9;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0;">
    <div style="font-size:12px;opacity:.85;">${esc(inf.club?.nombre || 'Todo Sobre Mi Club')}</div>
    <div style="font-size:20px;font-weight:700;margin-top:2px;">Informe mensual de ${esc(nombrePeriodo(inf.periodo))}</div>
  </div>
  <div style="border:1px solid #e5e7eb;border-top:none;border-radius:0 0 12px 12px;padding:18px 20px;">
    <p style="margin:0 0 12px;">Ya está listo el resumen del mes. Te lo dejamos adjunto en PDF.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      ${filas.map(([k, v]) => `<tr><td style="padding:6px 0;color:#6b7280;width:50%;">${esc(k)}</td><td style="padding:6px 0;font-weight:600;">${esc(v)}</td></tr>`).join('')}
    </table>
    ${alertas.length ? `<p style="margin:16px 0 6px;font-weight:700;">Para tener en cuenta</p><ul style="margin:0 0 0 18px;padding:0;font-size:14px;">${alertas.map((a) => `<li style="margin-bottom:4px;">${esc(a.texto)}</li>`).join('')}</ul>` : ''}
    <p style="margin:20px 0 6px;"><a href="${esc(panelUrl)}" style="background:#0a35c9;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:700;display:inline-block;">Ver el informe completo en el panel</a></p>
    <p style="margin:14px 0 0;font-size:12px;color:#6b7280;">Este correo llega solo a los administradores del club.</p>
  </div>
</div>`;
}

async function enviarInformeAdmins(clubId, informe) {
  try {
    if (!process.env.MAIL_USER || !process.env.MAIL_PASS) return false;
    const emails = await adminsDelClub(clubId);
    if (!emails.length) return false;
    const pdf = await generarPdfInforme(informe);
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS },
    });
    const club = informe.club?.nombre || '';
    const res = await Promise.allSettled(
      emails.map((to) =>
        transporter.sendMail({
          from: `"Todo Sobre Mi Club" <${process.env.MAIL_USER}>`,
          to,
          subject: `${club ? `[${club}] ` : ''}Informe mensual de ${nombrePeriodo(informe.periodo)}`,
          text: `Ya está listo el informe mensual de ${nombrePeriodo(informe.periodo)}. Lo encontrás adjunto en PDF y en el panel.`,
          html: armarHtml(informe),
          attachments: [{ filename: `informe-${informe.periodo}.pdf`, content: pdf, contentType: 'application/pdf' }],
        })
      )
    );
    res.forEach((x) => { if (x.status === 'rejected') console.error('❌ mail informe mensual:', x.reason?.message || x.reason); });
    return res.some((x) => x.status === 'fulfilled');
  } catch (e) {
    console.error('❌ mail informe mensual:', e?.message || e);
    return false;
  }
}

module.exports = { enviarInformeAdmins };
