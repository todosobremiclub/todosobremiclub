// src/services/informeAnualPdfService.js
// PDF (A4) del informe de cierre de año. Encabezado: logo del club a la izquierda
// y logo de TSMC a la derecha. Usa pdfkit (fuente estándar: sin emojis).
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

const AZUL = '#0a35c9';
const TEXTO = '#111827';
const GRIS = '#6b7280';
const VERDE = '#15803d';
const ROJO = '#b91c1c';
const MESES_C = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const money = (n) => '$ ' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const pc = (n) => (n === null || n === undefined ? '-' : `${n}%`);

// Solo PNG/JPEG (lo que soporta pdfkit)
function esImagenSoportada(buf) {
  if (!buf || buf.length < 8) return false;
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpg = buf[0] === 0xff && buf[1] === 0xd8;
  return png || jpg;
}

async function descargarLogo(url) {
  try {
    if (!url) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return esImagenSoportada(buf) ? buf : null;
  } catch (e) {
    console.warn('⚠ informe anual: no se pudo bajar el logo del club:', e.message);
    return null;
  }
}

function cargarLogoTsmc() {
  try {
    return fs.readFileSync(path.join(__dirname, '..', 'assets', 'logotsmc.png'));
  } catch (e) {
    console.warn('⚠ informe anual: falta src/assets/logotsmc.png');
    return null;
  }
}

async function generarPdfAnual(d) {
  const [logoClub, logoTsmc] = [await descargarLogo(d.club?.logo_url), cargarLogoTsmc()];
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 42, bufferPages: true });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 84;
    const L = 42;
    const asegurar = (alto) => { if (doc.y + alto > doc.page.height - 60) doc.addPage(); };
    const h2 = (t, color = AZUL, minimo = 120) => {
      asegurar(minimo); // evita títulos huérfanos al pie de la página
      doc.moveDown(0.9).fillColor(color).font('Helvetica-Bold').fontSize(14).text(t, L, doc.y, { width: W });
      doc.moveTo(L, doc.y + 2).lineTo(L + W, doc.y + 2).strokeColor(color).lineWidth(1.2).stroke();
      doc.moveDown(0.5).fillColor(TEXTO).font('Helvetica').fontSize(10);
    };
    const parrafo = (t, o = {}) => {
      asegurar(24);
      doc.fillColor(o.color || TEXTO).font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || 10).text(t, L, doc.y, { width: W, lineGap: 2 });
    };
    // Tarjetas de punto (virtud / deficiencia / oportunidad)
    const items = (lista, color) => {
      lista.forEach((it, i) => {
        const alto = doc.heightOfString(it.texto, { width: W - 34, lineGap: 2 }) + 30;
        asegurar(alto + 4);
        const y = doc.y;
        doc.roundedRect(L, y, W, alto, 6).fillAndStroke('#f9fafb', '#e5e7eb');
        doc.circle(L + 16, y + 17, 9).fill(color);
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9).text(String(i + 1), L + 11.5, y + 13.5, { width: 10, align: 'center', lineBreak: false });
        doc.fillColor(TEXTO).font('Helvetica-Bold').fontSize(10.5).text(it.titulo, L + 34, y + 8, { width: W - 44, lineBreak: false, ellipsis: true });
        doc.fillColor('#374151').font('Helvetica').fontSize(9.5).text(it.texto, L + 34, y + 23, { width: W - 44, lineGap: 2 });
        doc.y = y + alto + 6;
      });
    };

    // ---------- Encabezado: logo club (izq) | logo TSMC (der) ----------
    const altoHead = 62;
    if (logoClub) {
      try { doc.image(logoClub, L, 28, { fit: [150, altoHead], align: 'left', valign: 'center' }); }
      catch (e) { doc.fillColor(TEXTO).font('Helvetica-Bold').fontSize(13).text(d.club?.nombre || '', L, 48, { width: 200 }); }
    } else {
      doc.fillColor(TEXTO).font('Helvetica-Bold').fontSize(13).text(d.club?.nombre || '', L, 48, { width: 200 });
    }
    if (logoTsmc) {
      try { doc.image(logoTsmc, L + W - 150, 28, { fit: [150, altoHead], align: 'right', valign: 'center' }); } catch (e) { /* sin logo */ }
    }
    doc.moveTo(L, 28 + altoHead + 10).lineTo(L + W, 28 + altoHead + 10).strokeColor(AZUL).lineWidth(2.5).stroke();
    doc.y = 28 + altoHead + 26;
    doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(24).text(`Informe de cierre ${d.anio}`, L, doc.y, { width: W, align: 'center' });
    doc.fillColor(TEXTO).font('Helvetica').fontSize(13).text(d.club?.nombre || '', L, doc.y + 2, { width: W, align: 'center' });
    doc.fillColor(GRIS).fontSize(9).text('Resumen del año, fortalezas, puntos a mejorar y oportunidades', L, doc.y + 2, { width: W, align: 'center' });
    doc.moveDown(0.6);

    // ---------- KPIs ----------
    const f = d.finanzas, s = d.socios, m = d.morosos, ap = d.app;
    const kpis = [
      ['Socios activos', s ? String(s.activos) : '-', s ? `${s.altas} altas${s.bajas !== null ? ` / ${s.bajas} bajas` : ''}` : ''],
      ['Cuotas cobradas', f ? money(f.cuotas_total) : '-', f && f.variacion_vs_anio_anterior_pct !== null ? `${f.variacion_vs_anio_anterior_pct > 0 ? '+' : ''}${f.variacion_vs_anio_anterior_pct}% vs ${d.anio - 1}` : ''],
      ['Resultado del año', f && f.gastos_total > 0 ? money(f.resultado) : '-', f && f.gastos_total > 0 ? `Gastos ${money(f.gastos_total)}` : 'Sin gastos cargados'],
      ['Socios al día', m ? pc(m.pct_al_dia) : '-', m ? `${m.deben_2_o_mas} deben 2 o más cuotas` : ''],
    ];
    const kw = (W - 3 * 8) / 4;
    asegurar(64);
    const ky = doc.y;
    kpis.forEach((k, i) => {
      const x = L + i * (kw + 8);
      doc.roundedRect(x, ky, kw, 56, 6).fillAndStroke('#f3f6ff', '#dbe3f5');
      doc.fillColor(GRIS).font('Helvetica-Bold').fontSize(7.5).text(k[0].toUpperCase(), x + 8, ky + 8, { width: kw - 16, lineBreak: false });
      doc.fillColor(AZUL).font('Helvetica-Bold').fontSize(15).text(k[1], x + 8, ky + 21, { width: kw - 16, lineBreak: false, ellipsis: true });
      doc.fillColor(GRIS).font('Helvetica').fontSize(7.5).text(k[2], x + 8, ky + 42, { width: kw - 16, lineBreak: false, ellipsis: true });
    });
    doc.y = ky + 66;

    // ---------- Gráfico mensual ----------
    if (f && (f.cuotas_total > 0 || f.gastos_total > 0)) {
      h2('Evolución del año');
      const ing = f.cuotas_por_mes.map((v, i) => v + f.otros_ingresos_por_mes[i]);
      const max = Math.max(1, ...ing, ...f.gastos_por_mes);
      const gh = 110;
      asegurar(gh + 44);
      const gy = doc.y + 6;
      const colW = W / 12;
      doc.moveTo(L, gy + gh).lineTo(L + W, gy + gh).strokeColor('#d1d5db').lineWidth(0.8).stroke();
      for (let i = 0; i < 12; i++) {
        const x = L + i * colW + colW * 0.14;
        const bw = colW * 0.34;
        const h1 = (ing[i] / max) * gh;
        const h2g = (f.gastos_por_mes[i] / max) * gh;
        if (h1 > 0) doc.rect(x, gy + gh - h1, bw, h1).fill(AZUL);
        if (h2g > 0) doc.rect(x + bw + 2, gy + gh - h2g, bw, h2g).fill('#f59e0b');
        doc.fillColor(GRIS).font('Helvetica').fontSize(7.5).text(MESES_C[i], L + i * colW, gy + gh + 4, { width: colW, align: 'center', lineBreak: false });
      }
      doc.rect(L, gy + gh + 20, 8, 8).fill(AZUL);
      doc.fillColor(TEXTO).fontSize(8).text('Ingresos', L + 12, gy + gh + 20, { lineBreak: false });
      doc.rect(L + 70, gy + gh + 20, 8, 8).fill('#f59e0b');
      doc.fillColor(TEXTO).fontSize(8).text('Gastos', L + 82, gy + gh + 20, { lineBreak: false });
      doc.y = gy + gh + 38;
      const dv = d._derivados || {};
      if (dv.mejor_mes !== null && dv.mejor_mes !== undefined && dv.peor_mes !== dv.mejor_mes) {
        parrafo(`Mejor mes de cobranza: ${MESES_C[dv.mejor_mes]} (${money(f.cuotas_por_mes[dv.mejor_mes])}). Mes más bajo: ${MESES_C[dv.peor_mes]} (${money(f.cuotas_por_mes[dv.peor_mes])}).`, { color: GRIS, size: 9 });
      }
    }

    // ---------- Virtudes / Deficiencias / Oportunidades ----------
    h2('Mayores virtudes', VERDE);
    items(d.virtudes, VERDE);
    h2('Mayores deficiencias', ROJO);
    items(d.deficiencias, ROJO);
    h2(`Oportunidades de mejora para ${d.anio + 1}`, AZUL);
    items(d.oportunidades, AZUL);

    // ---------- Resumen final ----------
    h2('Resumen de cierre', AZUL, 230);
    const textoRes = d.resumen.parrafos.join('\n\n');
    const altoRes = doc.heightOfString(textoRes, { width: W - 28, lineGap: 3 }) + 28;
    asegurar(altoRes + 10);
    const ry = doc.y;
    doc.roundedRect(L, ry, W, altoRes, 8).fillAndStroke('#f3f6ff', '#c7d4f5');
    doc.fillColor(TEXTO).font('Helvetica').fontSize(10.5).text(textoRes, L + 14, ry + 14, { width: W - 28, lineGap: 3 });
    doc.y = ry + altoRes + 8;

    // ---------- Anexo de datos ----------
    const extra = [];
    if (d.asistencia && d.asistencia.eventos > 0) extra.push(`Asistencia: ${d.asistencia.eventos} eventos registrados, asistencia general ${pc(d.asistencia.pct_asistencia)}.`);
    if (d.comunicacion) extra.push(`Comunicación: ${d.comunicacion.noticias} noticias y ${d.comunicacion.notificaciones} notificaciones enviadas${d.comunicacion.whatsapp !== null ? `, ${d.comunicacion.whatsapp} mensajes de WhatsApp` : ''}.`);
    if (ap) extra.push(`App del socio: ${pc(ap.pct_alguna_vez)} ingresó alguna vez y ${pc(ap.pct_30_dias)} en los últimos 30 días.`);
    if (d.alcance_push) extra.push(`Alcance de notificaciones: ${d.alcance_push.con_push} de ${d.alcance_push.socios_activos} socios con celular registrado.`);
    if (d.panel) extra.push(`Uso del panel: ${d.panel.acciones} acciones en ${d.panel.dias} días del año.`);
    if (extra.length) {
      h2('Datos de referencia');
      extra.forEach((t) => { parrafo(t, { size: 9.5 }); doc.moveDown(0.25); });
    }
    parrafo(`Informe generado el ${new Date(d.generado_at).toLocaleDateString('es-AR')} con los datos cargados en la plataforma. Los datos de cobranza, app y socios sin pagos reflejan el estado a la fecha de generación.`, { color: GRIS, size: 8 });

    // ---------- Pie ----------
    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i++) {
      doc.switchToPage(rango.start + i);
      doc.page.margins.bottom = 0;
      doc.fillColor(GRIS).font('Helvetica').fontSize(8)
        .text(`Todo Sobre Mi Club - Cierre ${d.anio} - ${d.club?.nombre || ''} - Pagina ${i + 1} de ${rango.count}`, L, doc.page.height - 34, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { generarPdfAnual };
