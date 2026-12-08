// src/services/informePdfService.js
// Arma el PDF del informe mensual (A4) con pdfkit. Devuelve un Buffer.
// Solo texto y tablas simples (la fuente estándar no tiene emojis).
const PDFDocument = require('pdfkit');

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombrePeriodo = (p) => {
  const [a, m] = String(p).split('-');
  return `${MESES[Number(m) - 1] || m} ${a}`;
};
const money = (n) => '$ ' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const pc = (n) => (n === null || n === undefined ? '-' : `${n}%`);

const AZUL = '#0a35c9';
const GRIS = '#6b7280';
const TEXTO = '#111827';
const NIVEL = { alta: '#b91c1c', media: '#b45309', info: '#1d4ed8' };
const NIVEL_TXT = { alta: 'IMPORTANTE', media: 'ATENCION', info: 'INFO' };

function generarPdfInforme(inf) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 42, bufferPages: true });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 84;
    const asegurar = (alto) => {
      if (doc.y + alto > doc.page.height - 60) doc.addPage();
    };
    const h2 = (t) => {
      asegurar(50);
      doc.moveDown(0.8).fillColor(AZUL).font('Helvetica-Bold').fontSize(13).text(t);
      doc.moveTo(42, doc.y + 1).lineTo(42 + W, doc.y + 1).strokeColor('#dbe3f5').lineWidth(1).stroke();
      doc.moveDown(0.4).fillColor(TEXTO).font('Helvetica').fontSize(10);
    };
    const p = (t, o = {}) => {
      asegurar(20);
      doc.fillColor(o.color || TEXTO).font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || 10).text(t, { width: W });
    };
    const tabla = (cols, filas, max = 25) => {
      const total = cols.reduce((a, c) => a + c.w, 0);
      const esc = W / total;
      const dibujarFila = (vals, cab) => {
        asegurar(18);
        const y = doc.y;
        let x = 42;
        doc.font(cab ? 'Helvetica-Bold' : 'Helvetica').fontSize(cab ? 8.5 : 9).fillColor(cab ? GRIS : TEXTO);
        cols.forEach((c, i) => {
          doc.text(String(vals[i] ?? '-'), x + 2, y + 2, { width: c.w * esc - 4, height: 12, ellipsis: true, lineBreak: false });
          x += c.w * esc;
        });
        doc.x = 42;
        doc.y = y + 15;
        doc.moveTo(42, doc.y - 1).lineTo(42 + W, doc.y - 1).strokeColor('#eef2f7').lineWidth(0.5).stroke();
      };
      dibujarFila(cols.map((c) => c.t), true);
      filas.slice(0, max).forEach((f) => dibujarFila(cols.map((c) => c.v(f))));
      if (filas.length > max) p(`... y ${filas.length - max} más (ver el listado completo en el panel).`, { color: GRIS, size: 8.5 });
    };

    // ---------- Encabezado ----------
    doc.rect(0, 0, doc.page.width, 78).fill(AZUL);
    doc.fillColor('#ffffff').font('Helvetica').fontSize(10).text(inf.club?.nombre || 'Todo Sobre Mi Club', 42, 22);
    doc.font('Helvetica-Bold').fontSize(20).text(`Informe mensual - ${nombrePeriodo(inf.periodo)}`, 42, 38);
    doc.y = 96;
    if (inf.parcial) p('Mes en curso: datos hasta hoy.', { color: GRIS, size: 9 });

    // ---------- Alertas ----------
    h2('Para tener en cuenta');
    if (inf.alertas && inf.alertas.length) {
      inf.alertas.forEach((a) => {
        asegurar(34);
        doc.fillColor(NIVEL[a.nivel] || TEXTO).font('Helvetica-Bold').fontSize(8).text(NIVEL_TXT[a.nivel] || '', { continued: false });
        doc.fillColor(TEXTO).font('Helvetica').fontSize(10).text(a.texto, { width: W });
        doc.moveDown(0.35);
      });
    } else p('No hay nada puntual para destacar este mes.', { color: GRIS });

    // ---------- Resumen ----------
    const s = inf.socios, f = inf.finanzas, m = inf.morosos, ap = inf.app;
    h2('Resumen');
    const lineas = [];
    if (s) lineas.push(`Socios activos: ${s.activos} (${s.altas_mes} alta(s)${s.bajas_mes !== null && s.bajas_mes !== undefined ? `, ${s.bajas_mes} baja(s), saldo ${s.saldo_mes > 0 ? '+' : ''}${s.saldo_mes}` : ''}).`);
    if (f) lineas.push(`Cuotas cobradas: ${money(f.cuotas_cobradas)}${f.variacion_cuotas_pct !== null ? ` (${f.variacion_cuotas_pct > 0 ? '+' : ''}${f.variacion_cuotas_pct}% vs mes anterior)` : ''}.`);
    if (f) lineas.push(`Ingresos ${money(f.ingresos_totales)} - gastos ${money(f.gastos)} = resultado ${money(f.resultado)}.`);
    if (m) lineas.push(`Cobranza: ${pc(m.pct_al_dia)} al dia; deben 1 cuota: ${m.debe_1_cuota}; deben 2 o mas: ${m.deben_2_o_mas}; sin pagos registrados: ${m.sin_pagos_registrados}.`);
    if (ap) lineas.push(`App del socio: ${pc(ap.pct_30_dias)} ingreso en los ultimos 30 dias (${ap.ingresaron_ultimos_30_dias} de ${ap.socios_activos}).`);
    lineas.forEach((l) => p(l));

    // ---------- Morosos ----------
    if (m && m.listado && m.listado.length) {
      h2('Socios que deben 2 o mas cuotas');
      tabla(
        [{ t: 'N', w: 6, v: (x) => x.numero }, { t: 'Socio', w: 26, v: (x) => x.nombre }, { t: 'Actividad', w: 18, v: (x) => x.actividad }, { t: 'Cuotas', w: 8, v: (x) => x.cuotas_adeudadas }, { t: 'Ultimo pago', w: 12, v: (x) => x.ultimo_pago }, { t: 'Telefono', w: 16, v: (x) => x.telefono }],
        m.listado, 30
      );
    }

    // ---------- Altas y bajas ----------
    if (s && s.bajas_mes !== null && s.bajas_mes !== undefined) {
      h2('Altas y bajas');
      p(`Altas: ${s.altas_mes}. Bajas: ${s.bajas_mes}. Saldo del mes: ${s.saldo_mes > 0 ? '+' : ''}${s.saldo_mes}.`);
      if (s.listado_bajas && s.listado_bajas.length) {
        doc.moveDown(0.3);
        tabla([{ t: 'N', w: 6, v: (x) => x.numero }, { t: 'Socio dado de baja', w: 30, v: (x) => x.nombre }, { t: 'Actividad', w: 20, v: (x) => x.actividad }, { t: 'Fecha', w: 12, v: (x) => x.fecha }], s.listado_bajas, 15);
      }
    }

    // ---------- Asistencia ----------
    const a = inf.asistencia;
    if (a) {
      h2('Asistencia');
      if (a.eventos === 0) p('No se registro asistencia este mes.', { color: GRIS });
      else {
        p(`${a.eventos} evento(s) (${a.entrenamientos} entrenamientos, ${a.partidos} partidos). Asistencia general ${pc(a.pct_asistencia)}; promedio de ${a.promedio_presentes_por_evento} presentes por evento.`);
        const cf = a.cant_socios_con_faltas ?? (a.socios_con_3_o_mas_faltas || []).length;
        if (cf) p(`${cf} socio(s) faltaron al menos una vez${a.cant_socios_con_3_o_mas_faltas !== undefined ? ` (${a.cant_socios_con_3_o_mas_faltas} con 3 o mas)` : ''}.`);
        const lista = (a.socios_con_faltas || []).filter((x) => x.faltas >= 3);
        if (lista.length) {
          doc.moveDown(0.3);
          tabla([{ t: 'Socio', w: 30, v: (x) => x.nombre }, { t: 'Actividad', w: 20, v: (x) => x.actividad }, { t: 'Faltas', w: 12, v: (x) => `${x.faltas} de ${x.convocatorias}` }], lista, 15);
        }
      }
    }

    // ---------- Comunicación ----------
    const c = inf.comunicacion;
    if (c) {
      h2('Comunicacion');
      p(`Noticias publicadas: ${c.noticias_publicadas}. Notificaciones enviadas: ${c.notificaciones_enviadas}.${c.whatsapp ? ` WhatsApp: ${c.whatsapp.mensajes} enviados, ${pc(c.whatsapp.pct_leidos)} leidos, ${c.whatsapp.fallidos} fallidos.` : ''}`);
    }
    const al = inf.alcance_push;
    if (al) {
      p(`Alcance de notificaciones: ${al.con_push} de ${al.socios_activos} socios activos (${pc(al.pct_con_push)}) tienen un celular registrado para recibirlas.`);
    }

    // ---------- App ----------
    if (ap) {
      h2('App del socio');
      p(`Ingresaron alguna vez: ${ap.ingresaron_alguna_vez} de ${ap.socios_activos} (${pc(ap.pct_alguna_vez)}). Ultimos 30 dias: ${ap.ingresaron_ultimos_30_dias}. Ultimos 90 dias: ${ap.ingresaron_ultimos_90_dias}. Nunca ingresaron: ${ap.nunca_ingresaron}.`);
    }

    // ---------- Datos incompletos ----------
    const di = inf.datos_incompletos;
    if (di) {
      h2('Datos incompletos de los socios');
      p(`${di.con_algun_faltante} de ${di.total_activos} socios activos tienen algun dato sin cargar. Sin telefono: ${di.sin_telefono}. Sin mail: ${di.sin_email}. Sin foto: ${di.sin_foto}. Sin fecha de nacimiento: ${di.sin_nacimiento}.`);
    }

    // ---------- Pie ----------
    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i++) {
      doc.switchToPage(rango.start + i);
      doc.page.margins.bottom = 0; // evita que el pie genere páginas en blanco
      doc.fillColor(GRIS).font('Helvetica').fontSize(8)
        .text(`Todo Sobre Mi Club - Informe mensual ${nombrePeriodo(inf.periodo)} - Pagina ${i + 1} de ${rango.count}`, 42, doc.page.height - 34, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { generarPdfInforme, nombrePeriodo };
