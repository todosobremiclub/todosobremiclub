// routes/reportesRoutes.js
const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');
const router = express.Router();

// ===== AGRUPACIÓN DE CUENTA "TRANSFERENCIA" =====
// Los pagos por transferencia guardan en `cuenta` un texto libre distinto por
// movimiento (ej: "Transferencia (cuenta origen: Juan Pérez)"), porque el
// socio/admin puede aclarar el origen. Para los reportes de "Responsable"
// (Ingresos por responsable / Ingresos vs Gastos por responsable) todas esas
// variantes deben verse agrupadas como un único concepto "Transferencia".
// Se usa tanto para el SELECT/GROUP BY (resumen) como para el filtro de
// igualdad en los detalles (para que al hacer click en "Transferencia" traiga
// TODOS los movimientos, sin importar la cuenta de origen aclarada).
function cuentaAgrupadaSQL(col, fallback = "'Sin cuenta'") {
  return `CASE WHEN COALESCE(${col}, ${fallback}) ILIKE 'Transferencia%' THEN 'Transferencia' ELSE COALESCE(${col}, ${fallback}) END`;
}

// ===== EXPORT HELPERS =====
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');

function sendPDF(res, title, columns, rows) {
  const doc = new PDFDocument({ size: 'A4', margin: 40 });

  // Headers
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${String(title).replace(/\s+/g, '_')}.pdf"`
  );

  // Evitar crash si el cliente corta la descarga
  res.on('close', () => {
    try { doc.end(); } catch {}
  });

  // Evitar crash por errores internos de PDFKit
  doc.on('error', (err) => {
    console.error('❌ PDFKit error', err);
    try {
      if (!res.headersSent) res.status(500);
      res.end();
    } catch {}
  });

  doc.pipe(res);

  // ===== TÍTULO =====
  doc.font('Helvetica-Bold').fontSize(16).text(title, { align: 'center' });
  doc.moveDown(1);

  const startX = doc.page.margins.left;
  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  // ===== ANCHOS DINÁMICOS (evita NaN) =====
  // Si alguna columna trae width, lo respeta. Si no, reparte equitativo.
  const baseW = Math.floor(pageWidth / Math.max(1, columns.length));
  const colWidths = columns.map(c => {
    const w = Number(c?.width);
    return Number.isFinite(w) && w > 10 ? w : baseW;
  });

  // Ajuste final: que la suma no exceda el ancho del page
  let sumW = colWidths.reduce((a, b) => a + b, 0);
  if (sumW > pageWidth) {
    // Escala proporcionalmente hacia abajo
    const factor = pageWidth / sumW;
    for (let i = 0; i < colWidths.length; i++) {
      colWidths[i] = Math.max(40, Math.floor(colWidths[i] * factor));
    }
  }
  // Rellenar diferencia por redondeo en la última columna
  sumW = colWidths.reduce((a, b) => a + b, 0);
  if (colWidths.length) colWidths[colWidths.length - 1] += (pageWidth - sumW);

  const rowHeight = 16;
  let y = doc.y + 6;

  // ===== HEADER =====
  doc.fontSize(10).font('Helvetica-Bold');
  let x = startX;
  columns.forEach((col, i) => {
    doc.text(String(col.label ?? ''), x, y, { width: colWidths[i], align: 'left' });
    x += colWidths[i];
  });

  y += rowHeight;
  doc.moveTo(startX, y - 4).lineTo(startX + pageWidth, y - 4).stroke();

  // ===== FILAS =====
  const tableFont = columns.length >= 7 ? 8 : 9;
doc.font('Helvetica').fontSize(tableFont);

  rows.forEach((row) => {
    x = startX;
    columns.forEach((col, i) => {
      const value = row?.[col.key] ?? '';
      // Texto acotado para no romper layout
      const txt = String(value);
      doc.text(txt, x, y, {
  width: colWidths[i],
  align: 'left',
  lineBreak: false,
  ellipsis: true
});
      x += colWidths[i];
    });

    y += rowHeight;

    // Salto de página seguro
    if (y > doc.page.height - 60) {
      doc.addPage();
      y = doc.page.margins.top;

      // Repetir header en nueva página
      doc.fontSize(10).font('Helvetica-Bold');
      x = startX;
      columns.forEach((col, i) => {
        doc.text(String(col.label ?? ''), x, y, { width: colWidths[i], align: 'left' });
        x += colWidths[i];
      });
      y += rowHeight;
      doc.moveTo(startX, y - 4).lineTo(startX + pageWidth, y - 4).stroke();

      const tableFont = columns.length >= 7 ? 8 : 9;
doc.font('Helvetica').fontSize(tableFont);
    }
  });

  doc.end();
}

async function sendExcel(res, title, columns, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Reporte');

  ws.columns = columns.map(c => ({
    header: c.label,
    key: c.key,
    width: 25
  }));

  rows.forEach(r => ws.addRow(r));

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${title.replace(/\s+/g, '_')}.xlsx"`
  );

  await wb.xlsx.write(res);
  res.end();
}

// ===============================
// Helper: validar acceso al club
// ===============================
function requireClubAccess(req, res, next) {
  const { clubId } = req.params;
  const roles = req.user?.roles ?? [];
  const allowed = roles.some(
    r => String(r.club_id) === String(clubId) || r.role === 'superadmin'
  );
  if (!allowed) {
    return res.status(403).json({ ok: false, error: 'No autorizado para este club' });
  }
  next();
}

// Helper común para año (default año actual)
function getYearFromQuery(q) {
  const n = Number(q?.anio);
  const now = new Date();
  return n && n >= 2000 && n <= 2100 ? n : now.getFullYear();
}

function isClosedMonth(anio, mes) {
  const now = new Date();

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(now);

  const currentYear = Number(parts.find(p => p.type === 'year').value);
  const currentMonth = Number(parts.find(p => p.type === 'month').value);

  if (anio < currentYear) return true;
  if (anio > currentYear) return false;

  return mes < currentMonth;
}

// ===============================
// 1) Socios por Actividad / Categoría
// Vista principal: SOLO por Actividad (retraído)
// El detalle por Categoría se obtiene desde /detalle
// ===============================
router.get('/:clubId/reportes/socios-actividad-categoria', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;

  try {
    // 1) Obtener totales por ACTIVIDAD
    const r = await db.query(
      `
      SELECT
        COALESCE(actividad, 'Sin actividad') AS actividad,
        COUNT(*) AS total
      FROM socios
      WHERE club_id = $1
        AND activo = true
      GROUP BY actividad
      ORDER BY actividad
      `,
      [clubId]
    );

    // Formato de salida para tabla dinámica
    const rows = r.rows.map(row => ({
      actividad: row.actividad,
      cantidad: Number(row.total),
      // Esto le sirve al front para saber que tiene detalle
      _hasChildren: true    
    }));

    res.json({
      ok: true,
      title: 'Socios por Actividad',
      description: 'Total de socios activos agrupados por actividad. Hacé clic para ver categorías dentro de cada actividad.',
      columns: [
        { key: 'actividad', label: 'Actividad' },
        { key: 'cantidad', label: 'Total' }
      ],
      rows
    });

  } catch (e) {
    console.error('❌ reporte socios-actividad-categoria', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===============================
// DETALLE: Socios por Actividad → Categorías
// ===============================
router.get('/:clubId/reportes/socios-actividad-categoria/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const actividad = req.query.actividad ?? '';

  try {
    const r = await db.query(
      `
      SELECT
        COALESCE(categoria, 'Sin categoría') AS categoria,
        COUNT(*) AS cantidad
      FROM socios
      WHERE club_id = $1
        AND activo = true
        AND COALESCE(actividad, 'Sin actividad') = $2
      GROUP BY categoria
      ORDER BY categoria
      `,
      [clubId, actividad]
    );

    res.json({
      ok: true,
      rows: r.rows
    });

  } catch (e) {
    console.error('❌ detalle socios-actividad-categoria', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===============================
// ✅ NUEVO: Socios por Actividad ADICIONAL
// Un socio activo puede tener 0, 1 o varias actividades adicionales
// (columna socios.actividades_adicionales, guardada como texto JSON tipo
// '["Natación","Yoga"]'). Este endpoint desarma ese array y cuenta cuántos
// socios activos tienen cada actividad adicional (un mismo socio puede
// contarse en más de una fila si tiene varias).
// ===============================
router.get('/:clubId/reportes/socios-actividades-adicionales', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;

  try {
    const r = await db.query(
      `
      SELECT
        elem AS actividad_adicional,
        COUNT(*)::int AS cantidad
      FROM socios,
      LATERAL jsonb_array_elements_text(
        CASE
          WHEN actividades_adicionales IS NOT NULL AND actividades_adicionales <> ''
          THEN actividades_adicionales::jsonb
          ELSE '[]'::jsonb
        END
      ) AS elem
      WHERE club_id = $1
        AND activo = true
        AND tiene_actividades_adicionales = true
      GROUP BY elem
      ORDER BY elem
      `,
      [clubId]
    );

    res.json({
      ok: true,
      title: 'Socios por Actividad Adicional',
      description: 'Cantidad de socios activos con cada actividad adicional. Un socio con más de una actividad adicional se cuenta en cada una.',
      columns: [
        { key: 'actividad_adicional', label: 'Actividad adicional' },
        { key: 'cantidad', label: 'Cantidad' }
      ],
      rows: r.rows
    });
  } catch (e) {
    console.error('❌ reporte socios-actividades-adicionales', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// DETALLE: Socios por Actividad Adicional → listado de socios
router.get('/:clubId/reportes/socios-actividades-adicionales/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const actividadAdicional = req.query.actividad_adicional ?? '';

  if (!actividadAdicional) {
    return res.status(400).json({ ok: false, error: 'Falta actividad_adicional' });
  }

  try {
    const r = await db.query(
      `
      SELECT
        numero_socio, dni, nombre, apellido, telefono, fecha_ingreso
      FROM socios,
      LATERAL jsonb_array_elements_text(
        CASE
          WHEN actividades_adicionales IS NOT NULL AND actividades_adicionales <> ''
          THEN actividades_adicionales::jsonb
          ELSE '[]'::jsonb
        END
      ) AS elem
      WHERE club_id = $1
        AND activo = true
        AND tiene_actividades_adicionales = true
        AND elem = $2
      ORDER BY apellido, nombre
      `,
      [clubId, actividadAdicional]
    );

    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle socios-actividades-adicionales', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ============================================================
// EXPORT: Socios por Actividad / Categoría (MES o AÑO)
// Endpoints:
//  - /club/:clubId/reportes/socios-actividad-categoria/export/pdf?anio=2026&mes=4&modo=actividades
//  - /club/:clubId/reportes/socios-actividad-categoria/export/excel?anio=2026&modo=categorias&actividad=Futbol
// Parámetros:
//  - anio (obligatorio)
//  - mes  (opcional: si viene => exporta por mes; si no => por año)
//  - modo = "actividades" | "categorias"  (opcional; default "actividades")
//  - actividad (solo si modo="categorias")
// ============================================================

function endOfPeriodISO(anio, mes) {
  const y = Number(anio);
  if (!y || y < 2000 || y > 2100) return null;

  if (mes) {
    const m = Number(mes);
    if (!m || m < 1 || m > 12) return null;
    const lastDay = new Date(y, m, 0); // último día del mes
    return lastDay.toISOString().slice(0, 10);
  }

  return `${y}-12-31`; // fin de año
}

async function getSociosActCatExportData(clubId, q) {
  const { anio, mes, modo = 'actividades', actividad = '' } = q;
  const cutoff = endOfPeriodISO(anio, mes);
  if (!cutoff) throw new Error('Parámetros inválidos: anio obligatorio y mes opcional (1-12)');

  const periodoLabel = mes
    ? `${anio}-${String(mes).padStart(2, '0')}`
    : String(anio);

  // 📌 Si modo = categorias, devolvemos categorías dentro de UNA actividad
  if (String(modo).toLowerCase() === 'categorias') {
    const act = String(actividad || '').trim();
    const actFinal = act || 'Sin actividad';

    const r = await db.query(
      `
      SELECT
        COALESCE(categoria, 'Sin categoría') AS categoria,
        COUNT(*)::int AS cantidad
      FROM socios
      WHERE club_id = $1
        AND activo = true
        AND (fecha_ingreso IS NULL OR fecha_ingreso::date <= $2::date)
        AND COALESCE(actividad, 'Sin actividad') = $3
      GROUP BY categoria
      ORDER BY categoria
      `,
      [clubId, cutoff, actFinal]
    );

    return {
      title: `Socios por Categoría (${actFinal}) ${periodoLabel}`,
      columns: [
        { key: 'categoria', label: 'Categoría' },
        { key: 'cantidad', label: 'Cantidad' }
      ],
      rows: r.rows
    };
  }

  // 📌 Default: modo = actividades
  const r = await db.query(
    `
    SELECT
      COALESCE(actividad, 'Sin actividad') AS actividad,
      COUNT(*)::int AS cantidad
    FROM socios
    WHERE club_id = $1
      AND activo = true
      AND (fecha_ingreso IS NULL OR fecha_ingreso::date <= $2::date)
    GROUP BY actividad
    ORDER BY actividad
    `,
    [clubId, cutoff]
  );

  return {
    title: `Socios por Actividad ${periodoLabel}`,
    columns: [
      { key: 'actividad', label: 'Actividad' },
      { key: 'cantidad', label: 'Cantidad' }
    ],
    rows: r.rows
  };
}

// PDF
router.get(
  '/:clubId/reportes/socios-actividad-categoria/export/pdf',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;

      const data =
        (req.query.extra === 'actual' || !req.query.anio)
          ? await getSociosActCatActualDetalle(clubId, req.query)
          : await getSociosActCatExportData(clubId, req.query);

      // ✅ PDF usa sendPDF
      sendPDF(res, data.title, data.columns, data.rows);
    } catch (e) {
      console.error('❌ export pdf socios-actividad-categoria', e);
      res.status(400).json({ ok: false, error: e.message });
    }
  }
);

// EXCEL
router.get(
  '/:clubId/reportes/socios-actividad-categoria/export/excel',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;

      const data =
        (req.query.extra === 'actual' || !req.query.anio)
          ? await getSociosActCatActualDetalle(clubId, req.query)
          : await getSociosActCatExportData(clubId, req.query);

      await sendExcel(res, data.title, data.columns, data.rows);
    } catch (e) {
      console.error('❌ export excel socios-actividad-categoria', e);
      res.status(400).json({ ok: false, error: e.message });
    }
  }
);

async function getSociosActCatActualDetalle(clubId, q) {
  const { modo = 'actividades', actividad = '' } = q;

  let where = ['club_id = $1', 'activo = true'];
  let params = [clubId];
  let p = 2;

  if (modo === 'categorias' && actividad) {
    where.push(`actividad = $${p++}`);
    params.push(actividad);
  }

  const qSocios = `
    SELECT
      apellido,
      nombre,
      dni,
      actividad,
      categoria
    FROM socios
    WHERE ${where.join(' AND ')}
    ORDER BY actividad, categoria, apellido, nombre
  `;

  const r = await db.query(qSocios, params);

  return {
    title: 'Socios por Actividad y Categoría (Actual)',
    columns: [
      { key: 'apellido', label: 'Apellido' },
      { key: 'nombre', label: 'Nombre' },
      { key: 'dni', label: 'DNI' },
      { key: 'actividad', label: 'Actividad' },
      { key: 'categoria', label: 'Categoría' },
    ],
    rows: r.rows,
  };
}
// ===============================
// 2) Socios nuevos x fecha de ingreso x AÑO
// GET /club/:clubId/reportes/socios-nuevos-mes
// ===============================
router.get('/:clubId/reportes/socios-nuevos-mes', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;

  try {
    const r = await db.query(
      `
      SELECT
        EXTRACT(YEAR FROM fecha_ingreso)::int AS anio,
        COUNT(*) AS total
      FROM socios
      WHERE club_id = $1
        AND fecha_ingreso IS NOT NULL
      GROUP BY anio
      ORDER BY anio
      `,
      [clubId]
    );

    // Cada año tendrá flecha (_hasChildren) para desplegar meses
    const rows = r.rows.map(row => ({
      anio: row.anio,
      cantidad: Number(row.total),
      _hasChildren: true
    }));

    res.json({
      ok: true,
      title: 'Socios nuevos por año',
      description: 'Cantidad de socios ingresados por año. Hacé clic en un año para ver el detalle por mes.',
      columns: [
        { key: 'anio',     label: 'Año' },
        { key: 'cantidad', label: 'Cantidad' }
      ],
      rows
    });

  } catch (e) {
    console.error('❌ reporte socios-nuevos-mes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===============================
// DETALLE MESES: Socios nuevos por mes dentro de un año
// GET /club/:clubId/reportes/socios-nuevos-mes/meses?anio=2024
// ===============================
router.get('/:clubId/reportes/socios-nuevos-mes/meses', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);

  if (!anio) {
    return res.status(400).json({ ok: false, error: 'Parametro "anio" es obligatorio' });
  }

  const MESES = [
    'Enero','Febrero','Marzo','Abril','Mayo','Junio',
    'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
  ];

  try {
    const r = await db.query(
      `
      SELECT
        EXTRACT(MONTH FROM fecha_ingreso)::int AS mes_num,
        COUNT(*) AS cantidad
      FROM socios
      WHERE club_id = $1
        AND fecha_ingreso IS NOT NULL
        AND EXTRACT(YEAR FROM fecha_ingreso) = $2
      GROUP BY mes_num
      ORDER BY mes_num
      `,
      [clubId, anio]
    );

    const rows = r.rows.map(row => ({
      mes: MESES[row.mes_num - 1],
      cantidad: Number(row.cantidad),
      mes_num: row.mes_num        // 👈 NUEVO
    }));

    res.json({ ok: true, rows });

  } catch (e) {
    console.error('❌ detalle meses socios-nuevos-mes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// ===============================
// 3) Ingreso por fecha de pago (AÑO → detalle por MES)
// ===============================
router.get('/:clubId/reportes/ingreso-fecha-pago', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { desde, hasta } = req.query;

  const MESES = [
    'Enero','Febrero','Marzo','Abril','Mayo','Junio',
    'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
  ];

  try {
    const where = ['pm.club_id = $1'];
    const params = [clubId];
    let p = 2;

    if (desde) { where.push(`pm.fecha_pago >= $${p++}`); params.push(desde); }
    if (hasta) { where.push(`pm.fecha_pago <= $${p++}`); params.push(hasta); }

    const q = `
      SELECT
        EXTRACT(YEAR FROM pm.fecha_pago)::int AS anio,
        SUM(pm.monto) AS total
      FROM pagos_mensuales pm
      WHERE ${where.join(' AND ')}
      GROUP BY EXTRACT(YEAR FROM pm.fecha_pago)
      ORDER BY EXTRACT(YEAR FROM pm.fecha_pago)
    `;

    const r = await db.query(q, params);

    const rows = r.rows.map(x => ({
      anio: x.anio,
      total: Number(x.total),
      _hasChildren: true
    }));

    res.json({
      ok: true,
      title: 'Ingresos por fecha de pago (por Año)',
      description: 'Hacé clic en un año para ver los montos por mes.',
      columns: [
        { key: 'anio', label: 'Año' },
        { key: 'total', label: 'Total (ARS)' }
      ],
      rows
    });

  } catch (e) {
    console.error('❌ ingreso-fecha-pago', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});
// ===============================
// DETALLE: Ingreso por fecha de pago → meses
// GET /club/:clubId/reportes/ingreso-fecha-pago/meses?anio=2024
// ===============================
router.get('/:clubId/reportes/ingreso-fecha-pago/meses', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);

  if (!anio) {
    return res.status(400).json({ ok: false, error: 'Falta el parámetro anio' });
  }

  const MESES = [
    'Enero','Febrero','Marzo','Abril','Mayo','Junio',
    'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
  ];

  try {
    const q = `
      SELECT
        EXTRACT(MONTH FROM pm.fecha_pago)::int AS mes_num,
        SUM(pm.monto) AS total
      FROM pagos_mensuales pm
      WHERE pm.club_id = $1
        AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
      GROUP BY mes_num
      ORDER BY mes_num;
    `;

    const r = await db.query(q, [clubId, anio]);

    const rows = r.rows.map(row => ({
      mes: MESES[row.mes_num - 1],
      total: Number(row.total)
    }));

    res.json({ ok: true, rows });

  } catch (e) {
    console.error('❌ ingreso-fecha-pago/meses', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// ===============================
// 4) Ingreso por mes pagado (AÑO → detalle por MES PAGADO)
// ===============================
router.get('/:clubId/reportes/ingreso-mes-pagado', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;

  try {
    const r = await db.query(
      `
      SELECT
        pm.anio AS anio,
        SUM(pm.monto) AS total
      FROM pagos_mensuales pm
      WHERE pm.club_id = $1
      GROUP BY pm.anio
      ORDER BY pm.anio
      `,
      [clubId]
    );

    const rows = r.rows.map(row => ({
      anio: row.anio,
      total: Number(row.total),
      _hasChildren: true
    }));

    res.json({
      ok: true,
      title: 'Ingresos por mes pagado (por Año)',
      description: 'Totales agrupados por año. Hacé clic para ver los montos por mes pagado.',
      columns: [
        { key: 'anio',  label: 'Año' },
        { key: 'total', label: 'Total (ARS)' }
      ],
      rows
    });

  } catch (e) {
    console.error('❌ ingreso-mes-pagado', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===============================
// DETALLE: Ingreso por mes pagado → meses
// GET /club/:clubId/reportes/ingreso-mes-pagado/meses?anio=2024
// ===============================
router.get('/:clubId/reportes/ingreso-mes-pagado/meses', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);

  if (!anio) {
    return res.status(400).json({ ok: false, error: 'Falta parámetro anio' });
  }

  const MESES = [
    'Enero','Febrero','Marzo','Abril','Mayo','Junio',
    'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
  ];

  try {
    const q = `
      SELECT
        pm.mes AS mes_num,
        SUM(pm.monto) AS total
      FROM pagos_mensuales pm
      WHERE pm.club_id = $1
        AND pm.anio = $2
      GROUP BY mes_num
      ORDER BY mes_num
    `;

    const r = await db.query(q, [clubId, anio]);

    res.json({
      ok: true,
      rows: r.rows.map(row => ({
        mes: MESES[row.mes_num - 1],
        total: Number(row.total)
      }))
    });

  } catch (e) {
    console.error('❌ ingreso-mes-pagado/meses', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ===============================
// NUEVO: Socios impagos por mes (por AÑO)
// GET /club/:clubId/reportes/impagos-mes?anio=2026
// ===============================
router.get(
  '/:clubId/reportes/impagos-mes',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = getYearFromQuery(req.query); // helper ya definido arriba
    const actividad = (req.query.actividad || '').toString().trim() || null;
    const categoria = (req.query.categoria || '').toString().trim() || null;
    const MESES = [
      'Enero','Febrero','Marzo','Abril','Mayo','Junio',
      'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
    ];

    try {
      const q = `
WITH meses AS (
  SELECT generate_series(1,12)::int AS mes_num
),
socios_activos AS (
  -- ✅ FIX: el filtro de becado se movió a la CTE "base" de abajo, porque
  -- ahí es donde tenemos el mes puntual (m.mes_num) de cada fila — becado
  -- ahora se evalúa por HISTORIAL (socio_becado_historial), no por el
  -- valor actual de s.becado, para que un cambio de becado hoy no altere
  -- los meses ya pasados (ver migración 2026-09-30_socio_becado_historial).
  SELECT s.id, s.fecha_ingreso
  FROM socios s
  WHERE s.club_id = $1
    AND s.activo = true
    AND ($3::text IS NULL OR s.actividad = $3)
    AND ($4::text IS NULL OR s.categoria = $4)
    AND NOT EXISTS (
      SELECT 1 FROM actividades act
      WHERE act.club_id = s.club_id
        AND act.nombre = s.actividad
        AND act.activo = true
        AND act.modalidad_pago = 'por_clases'
    )
),
base AS (
  SELECT
    m.mes_num,
    s.id AS socio_id
  FROM meses m
  CROSS JOIN socios_activos s
  WHERE (
    s.fecha_ingreso IS NULL
    OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
    OR (
      EXTRACT(YEAR FROM s.fecha_ingreso) = $2
      AND EXTRACT(MONTH FROM s.fecha_ingreso) <= m.mes_num
    )
  )
  -- ✅ FIX: becado histórico al cierre de ese mes puntual (m.mes_num), en
  -- vez de s.becado actual. Si el socio no tiene historial todavía (nunca
  -- se le tocó el campo desde que existe esta tabla), se usa su becado
  -- actual como mejor aproximación disponible.
  AND NOT COALESCE(
    (
      SELECT h.becado
      FROM socio_becado_historial h
      WHERE h.socio_id = s.id
        AND h.vigente_desde <= (make_date($2::int, m.mes_num, 1) + INTERVAL '1 month - 1 day')::date
      ORDER BY h.vigente_desde DESC
      LIMIT 1
    ),
    (SELECT s2.becado FROM socios s2 WHERE s2.id = s.id)
  )
),
pagos AS (
  SELECT
    socio_id,
    mes AS mes_num,
    BOOL_AND(COALESCE(pago_completo, true)) AS pago_completo_total
  FROM pagos_mensuales
  WHERE club_id = $1
    AND anio = $2
  GROUP BY socio_id, mes
)
SELECT
  b.mes_num,
  COUNT(1) AS cantidad
FROM base b
LEFT JOIN pagos p
  ON p.socio_id = b.socio_id
 AND p.mes_num = b.mes_num
WHERE p.socio_id IS NULL
GROUP BY b.mes_num
ORDER BY b.mes_num;
      `;

      const r = await db.query(q, [clubId, anio, actividad, categoria]);

      // Filtrar meses según fecha actual
      const now = new Date();
      const currentYear = now.getFullYear();
      const currentMonth = now.getMonth() + 1;

      const rowsRaw = r.rows.map((row) => ({
        anio,
        mes: MESES[row.mes_num - 1],
        cantidad: Number(row.cantidad),
        mes_num: row.mes_num,
      }));

      const rows =
        anio === currentYear
          ? rowsRaw.filter((x) => x.mes_num <= currentMonth)
          : rowsRaw;

      return res.json({
        ok: true,
        title: `Socios impagos por mes`,
        description:
          'Cantidad de socios activos que no registran pago en el mes indicado, considerando la fecha de ingreso (no se muestran meses anteriores al ingreso del socio).',
        columns: [
          { key: 'mes', label: 'Mes' },
          { key: 'cantidad', label: 'Socios sin pago' }
        ],
        rows
      });
    } catch (e) {
      console.error('❌ reporte impagos-mes', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// DETALLE: Socios impagos por mes (paginado)
// GET /club/:clubId/reportes/impagos-mes/detalle?anio=2026&mes=3&limit=20&offset=0
// ===============================
router.get(
  '/:clubId/reportes/impagos-mes/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);
    const limit = Math.min(Number(req.query.limit) || 20, 100); // máx 100
    const offset = Number(req.query.offset) || 0;
    const actividad = (req.query.actividad || '').toString().trim() || null;
    const categoria = (req.query.categoria || '').toString().trim() || null;

    if (!anio || !mes) {
      return res
        .status(400)
        .json({ ok: false, error: 'anio y mes son obligatorios' });
    }

    try {
const qDetalle = `
SELECT
  s.id,
  s.numero_socio,
  s.dni,
  s.nombre,
  s.apellido,
  s.actividad,
  s.categoria,
  s.fecha_ingreso,
  CASE
    WHEN gf_miembro.id IS NOT NULL THEN 0
    ELSE
      COALESCE(
        CASE
          WHEN ec.id      IS NOT NULL THEN ec.monto
          WHEN gf_jefe.id IS NOT NULL THEN act_gf.precio_mensual
          ELSE act.precio_mensual
        END, 0
      ) + COALESCE(adic.adicionales_monto, 0)
  END AS monto_cuota,
CASE  
  WHEN pm.socio_id IS NULL THEN 'Sin pago'  
END
AS estado_pago
FROM socios s
LEFT JOIN (
  SELECT
    socio_id,
    mes,
    BOOL_AND(COALESCE(pago_completo, true)) AS pago_completo_total
  FROM pagos_mensuales
  WHERE club_id = $1
    AND anio = $2
    AND mes = $3
  GROUP BY socio_id, mes
) pm
  ON pm.socio_id = s.id
 AND pm.mes = $3
LEFT JOIN excepciones_cuota ec
  ON ec.id = s.excepcion_cuota_id
 AND ec.club_id = s.club_id
 AND ec.activo = true
LEFT JOIN grupos_familiares gf_jefe
  ON gf_jefe.club_id = s.club_id
 AND gf_jefe.jefe_socio_id = s.id
 AND gf_jefe.activo = true
LEFT JOIN grupos_familiares_miembros gfm
  ON gfm.socio_id = s.id
LEFT JOIN grupos_familiares gf_miembro
  ON gf_miembro.id = gfm.grupo_familiar_id
 AND gf_miembro.activo = true
LEFT JOIN actividades act
  ON act.club_id = s.club_id
 AND act.nombre = s.actividad
 AND act.activo = true
LEFT JOIN actividades act_gf
  ON act_gf.club_id = s.club_id
 AND act_gf.nombre = 'Grupo Familiar'
 AND act_gf.activo = true
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(aa.precio_mensual), 0) AS adicionales_monto
  FROM jsonb_array_elements_text(
    COALESCE(NULLIF(s.actividades_adicionales, ''), '[]')::jsonb
  ) ad(nombre)
  LEFT JOIN actividades_adicionales aa
    ON aa.club_id = s.club_id
   AND aa.activo = true
   AND TRIM(aa.nombre) = TRIM(ad.nombre)
) adic ON true
WHERE s.club_id = $1
  AND s.activo = true
  -- ✅ FIX: becado histórico del mes $2/$3 (no el valor actual de
  -- s.becado), ver migración 2026-09-30_socio_becado_historial.
  AND NOT COALESCE(
    (
      SELECT h.becado
      FROM socio_becado_historial h
      WHERE h.socio_id = s.id
        AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
      ORDER BY h.vigente_desde DESC
      LIMIT 1
    ),
    s.becado
  )
  AND COALESCE(act.modalidad_pago, 'mensual') <> 'por_clases'
  AND (
    s.fecha_ingreso IS NULL
    OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
    OR (
      EXTRACT(YEAR FROM s.fecha_ingreso) = $2
      AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
    )
  )
AND pm.socio_id IS NULL
AND ($6::text IS NULL OR s.actividad = $6)
AND ($7::text IS NULL OR s.categoria = $7)
ORDER BY s.numero_socio ASC
LIMIT $4 OFFSET $5;
      `;

const qCount = `
SELECT
  COUNT(1) AS total,
  COALESCE(SUM(
    CASE
      WHEN gf_miembro.id IS NOT NULL THEN 0
      ELSE
        COALESCE(
          CASE
            WHEN ec.id      IS NOT NULL THEN ec.monto
            WHEN gf_jefe.id IS NOT NULL THEN act_gf.precio_mensual
            ELSE act.precio_mensual
          END, 0
        ) + COALESCE(adic.adicionales_monto, 0)
    END
  ), 0) AS total_monto
FROM socios s
LEFT JOIN (
  SELECT
    socio_id,
    mes,
    BOOL_AND(COALESCE(pago_completo, true)) AS pago_completo_total
  FROM pagos_mensuales
  WHERE club_id = $1
    AND anio = $2
    AND mes = $3
  GROUP BY socio_id, mes
) pm
  ON pm.socio_id = s.id
 AND pm.mes = $3
LEFT JOIN excepciones_cuota ec
  ON ec.id = s.excepcion_cuota_id
 AND ec.club_id = s.club_id
 AND ec.activo = true
LEFT JOIN grupos_familiares gf_jefe
  ON gf_jefe.club_id = s.club_id
 AND gf_jefe.jefe_socio_id = s.id
 AND gf_jefe.activo = true
LEFT JOIN grupos_familiares_miembros gfm
  ON gfm.socio_id = s.id
LEFT JOIN grupos_familiares gf_miembro
  ON gf_miembro.id = gfm.grupo_familiar_id
 AND gf_miembro.activo = true
LEFT JOIN actividades act
  ON act.club_id = s.club_id
 AND act.nombre = s.actividad
 AND act.activo = true
LEFT JOIN actividades act_gf
  ON act_gf.club_id = s.club_id
 AND act_gf.nombre = 'Grupo Familiar'
 AND act_gf.activo = true
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(aa.precio_mensual), 0) AS adicionales_monto
  FROM jsonb_array_elements_text(
    COALESCE(NULLIF(s.actividades_adicionales, ''), '[]')::jsonb
  ) ad(nombre)
  LEFT JOIN actividades_adicionales aa
    ON aa.club_id = s.club_id
   AND aa.activo = true
   AND TRIM(aa.nombre) = TRIM(ad.nombre)
) adic ON true
WHERE s.club_id = $1
  AND s.activo = true
  -- ✅ FIX: becado histórico del mes $2/$3 (no el valor actual de
  -- s.becado), ver migración 2026-09-30_socio_becado_historial.
  AND NOT COALESCE(
    (
      SELECT h.becado
      FROM socio_becado_historial h
      WHERE h.socio_id = s.id
        AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
      ORDER BY h.vigente_desde DESC
      LIMIT 1
    ),
    s.becado
  )
  AND COALESCE(act.modalidad_pago, 'mensual') <> 'por_clases'
  AND (
    s.fecha_ingreso IS NULL
    OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
    OR (
      EXTRACT(YEAR FROM s.fecha_ingreso) = $2
      AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
    )
  )
  AND pm.socio_id IS NULL
  AND ($4::text IS NULL OR s.actividad = $4)
  AND ($5::text IS NULL OR s.categoria = $5);
      `;

      const [rDetalle, rCount] = await Promise.all([
        db.query(qDetalle, [clubId, anio, mes, limit, offset, actividad, categoria]),
        db.query(qCount, [clubId, anio, mes, actividad, categoria])
      ]);

      const total = Number(rCount.rows[0].total);
      const totalMonto = Number(rCount.rows[0].total_monto);

      return res.json({
        ok: true,
        total,
        totalMonto,
        limit,
        offset,
        items: rDetalle.rows
      });
    } catch (e) {
      console.error('❌ detalle impagos-mes', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ============================================================
// EXPORT: Cuotas impagas (MES o AÑO)
// PDF:   /club/:clubId/reportes/impagos-mes/export/pdf?anio=2026&mes=4
// EXCEL: /club/:clubId/reportes/impagos-mes/export/excel?anio=2026&mes=4
// Si NO viene mes => resumen anual por mes
// ============================================================

// PDF
router.get(
  '/:clubId/reportes/impagos-mes/export/pdf',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);
    const actividad = (req.query.actividad || '').toString().trim() || null;
    const categoria = (req.query.categoria || '').toString().trim() || null;

    if (!anio) {
      return res.status(400).json({ ok: false, error: 'anio es obligatorio' });
    }

    try {
      // =========================
      // CASO AÑO: resumen por mes
      // =========================
      if (!mes) {
        const MESES = [
          'Enero','Febrero','Marzo','Abril','Mayo','Junio',
          'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
        ];

        const q = `
          WITH meses AS (
            SELECT generate_series(1,12)::int AS mes_num
          ),
          socios_activos AS (
            -- ✅ FIX: el filtro de becado se movió a "base" (usa historial, no
            -- el valor actual de s.becado; ver migración 2026-09-30).
            SELECT s.id, s.fecha_ingreso
            FROM socios s
            WHERE s.club_id = $1
              AND s.activo = true
              AND ($3::text IS NULL OR s.actividad = $3)
              AND ($4::text IS NULL OR s.categoria = $4)
              AND NOT EXISTS (
                SELECT 1 FROM actividades act
                WHERE act.club_id = s.club_id
                  AND act.nombre = s.actividad
                  AND act.activo = true
                  AND act.modalidad_pago = 'por_clases'
              )
          ),
          base AS (
            SELECT
              m.mes_num,
              s.id AS socio_id
            FROM meses m
            CROSS JOIN socios_activos s
            WHERE (
              s.fecha_ingreso IS NULL
              OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
              OR (
                EXTRACT(YEAR FROM s.fecha_ingreso) = $2
                AND EXTRACT(MONTH FROM s.fecha_ingreso) <= m.mes_num
              )
            )
            AND NOT COALESCE(
              (
                SELECT h.becado
                FROM socio_becado_historial h
                WHERE h.socio_id = s.id
                  AND h.vigente_desde <= (make_date($2::int, m.mes_num, 1) + INTERVAL '1 month - 1 day')::date
                ORDER BY h.vigente_desde DESC
                LIMIT 1
              ),
              (SELECT s2.becado FROM socios s2 WHERE s2.id = s.id)
            )
          ),
          pagos AS (
            SELECT socio_id, mes AS mes_num
            FROM pagos_mensuales
            WHERE club_id = $1
              AND anio = $2
          )
          SELECT
            b.mes_num,
            COUNT(*)::int AS cantidad
          FROM base b
          LEFT JOIN pagos p
            ON p.socio_id = b.socio_id
           AND p.mes_num = b.mes_num
          WHERE p.socio_id IS NULL
          GROUP BY b.mes_num
          ORDER BY b.mes_num;
        `;

        const r = await db.query(q, [clubId, anio, actividad, categoria]);
        const rows = r.rows.map(x => ({
          mes: MESES[x.mes_num - 1],
          cantidad: x.cantidad
        }));

        return sendPDF(
          res,
          `Cuotas_impagas_${anio}`,
          [
            { key: 'mes', label: 'Mes' },
            { key: 'cantidad', label: 'Socios sin pago' }
          ],
          rows
        );
      }

      // =========================
      // CASO MES: detalle de socios impagos
      // =========================
      if (mes < 1 || mes > 12) {
        return res.status(400).json({ ok: false, error: 'mes inválido (1-12)' });
      }

      const q = `
        SELECT
          s.numero_socio,
          s.dni,
          s.apellido,
          s.nombre,
          s.actividad,
          s.categoria,
          s.telefono,
          s.fecha_ingreso
        FROM socios s
        LEFT JOIN pagos_mensuales pm
          ON pm.socio_id = s.id
         AND pm.club_id = $1
         AND pm.anio = $2
         AND pm.mes = $3
        LEFT JOIN actividades act
          ON act.club_id = s.club_id
         AND act.nombre = s.actividad
         AND act.activo = true
        WHERE s.club_id = $1
          AND s.activo = true
          -- ✅ FIX: becado histórico del mes $2/$3 (no el valor actual de
          -- s.becado), ver migración 2026-09-30_socio_becado_historial.
          AND NOT COALESCE(
            (
              SELECT h.becado
              FROM socio_becado_historial h
              WHERE h.socio_id = s.id
                AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
              ORDER BY h.vigente_desde DESC
              LIMIT 1
            ),
            s.becado
          )
          AND COALESCE(act.modalidad_pago, 'mensual') <> 'por_clases'
          AND (
            s.fecha_ingreso IS NULL
            OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
            OR (
              EXTRACT(YEAR FROM s.fecha_ingreso) = $2
              AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
            )
          )
          AND pm.id IS NULL
          AND ($4::text IS NULL OR s.actividad = $4)
          AND ($5::text IS NULL OR s.categoria = $5)
        ORDER BY s.numero_socio ASC
      `;

      const r = await db.query(q, [clubId, anio, mes, actividad, categoria]);

const rows = r.rows.map(s => ({
  ...s,
  fecha_ingreso: s.fecha_ingreso
    ? new Date(s.fecha_ingreso).toISOString().slice(0, 10) // yyyy-mm-dd
    : ''
}));

return sendPDF(
  res,
  `Cuotas_impagas_${anio}-${String(mes).padStart(2, '0')}`,
  [
    { key:'numero_socio', label:'N° Socio', width: 55 },
    { key:'dni',          label:'DNI',     width: 70 },
    { key:'apellido',     label:'Apellido',width: 85 },
    { key:'nombre',       label:'Nombre',  width: 85 },
    { key:'actividad',    label:'Actividad',width: 70 },
    { key:'categoria',    label:'Categoría',width: 70 },
    { key:'telefono',     label:'Teléfono', width: 75 },
    { key:'fecha_ingreso',label:'Fecha ing.',width: 60 }
  ],
  rows
);

    } catch (e) {
      console.error('❌ export pdf impagos-mes', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// EXCEL
router.get(
  '/:clubId/reportes/impagos-mes/export/excel',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);
    const actividad = (req.query.actividad || '').toString().trim() || null;
    const categoria = (req.query.categoria || '').toString().trim() || null;

    if (!anio) {
      return res.status(400).json({ ok: false, error: 'anio es obligatorio' });
    }

    try {
      // =========================
      // CASO AÑO: resumen por mes
      // =========================
      if (!mes) {
        const MESES = [
          'Enero','Febrero','Marzo','Abril','Mayo','Junio',
          'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
        ];

        const q = `
          WITH meses AS (
            SELECT generate_series(1,12)::int AS mes_num
          ),
          socios_activos AS (
            -- ✅ FIX: el filtro de becado se movió a "base" (usa historial, no
            -- el valor actual de s.becado; ver migración 2026-09-30).
            SELECT s.id, s.fecha_ingreso
            FROM socios s
            WHERE s.club_id = $1
              AND s.activo = true
              AND ($3::text IS NULL OR s.actividad = $3)
              AND ($4::text IS NULL OR s.categoria = $4)
              AND NOT EXISTS (
                SELECT 1 FROM actividades act
                WHERE act.club_id = s.club_id
                  AND act.nombre = s.actividad
                  AND act.activo = true
                  AND act.modalidad_pago = 'por_clases'
              )
          ),
          base AS (
            SELECT
              m.mes_num,
              s.id AS socio_id
            FROM meses m
            CROSS JOIN socios_activos s
            WHERE (
              s.fecha_ingreso IS NULL
              OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
              OR (
                EXTRACT(YEAR FROM s.fecha_ingreso) = $2
                AND EXTRACT(MONTH FROM s.fecha_ingreso) <= m.mes_num
              )
            )
            AND NOT COALESCE(
              (
                SELECT h.becado
                FROM socio_becado_historial h
                WHERE h.socio_id = s.id
                  AND h.vigente_desde <= (make_date($2::int, m.mes_num, 1) + INTERVAL '1 month - 1 day')::date
                ORDER BY h.vigente_desde DESC
                LIMIT 1
              ),
              (SELECT s2.becado FROM socios s2 WHERE s2.id = s.id)
            )
          ),
          pagos AS (
            SELECT socio_id, mes AS mes_num
            FROM pagos_mensuales
            WHERE club_id = $1
              AND anio = $2
          )
          SELECT
            b.mes_num,
            COUNT(*)::int AS cantidad
          FROM base b
          LEFT JOIN pagos p
            ON p.socio_id = b.socio_id
           AND p.mes_num = b.mes_num
          WHERE p.socio_id IS NULL
          GROUP BY b.mes_num
          ORDER BY b.mes_num;
        `;

        const r = await db.query(q, [clubId, anio, actividad, categoria]);
        const rows = r.rows.map(x => ({
          mes: MESES[x.mes_num - 1],
          cantidad: x.cantidad
        }));

        // ✅ FIX CLAVE: en EXCEL debe ser sendExcel (no sendPDF)
        return sendExcel(
          res,
          `Cuotas_impagas_${anio}`,
          [
            { key: 'mes', label: 'Mes' },
            { key: 'cantidad', label: 'Socios sin pago' }
          ],
          rows
        );
      }

      // =========================
      // CASO MES: detalle de socios impagos
      // =========================
      if (mes < 1 || mes > 12) {
        return res.status(400).json({ ok: false, error: 'mes inválido (1-12)' });
      }

      const q = `
        SELECT
          s.numero_socio,
          s.dni,
          s.apellido,
          s.nombre,
          s.actividad,
          s.categoria,
          s.telefono,
          s.fecha_ingreso
        FROM socios s
        LEFT JOIN pagos_mensuales pm
          ON pm.socio_id = s.id
         AND pm.club_id = $1
         AND pm.anio = $2
         AND pm.mes = $3
        LEFT JOIN actividades act
          ON act.club_id = s.club_id
         AND act.nombre = s.actividad
         AND act.activo = true
        WHERE s.club_id = $1
          AND s.activo = true
          -- ✅ FIX: becado histórico del mes $2/$3 (no el valor actual de
          -- s.becado), ver migración 2026-09-30_socio_becado_historial.
          AND NOT COALESCE(
            (
              SELECT h.becado
              FROM socio_becado_historial h
              WHERE h.socio_id = s.id
                AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
              ORDER BY h.vigente_desde DESC
              LIMIT 1
            ),
            s.becado
          )
          AND COALESCE(act.modalidad_pago, 'mensual') <> 'por_clases'
          AND (
            s.fecha_ingreso IS NULL
            OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
            OR (
              EXTRACT(YEAR FROM s.fecha_ingreso) = $2
              AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
            )
          )
          AND pm.id IS NULL
          AND ($4::text IS NULL OR s.actividad = $4)
          AND ($5::text IS NULL OR s.categoria = $5)
        ORDER BY s.numero_socio ASC
      `;

      const r = await db.query(q, [clubId, anio, mes, actividad, categoria]);

      return sendExcel(
        res,
        `Cuotas_impagas_${anio}-${String(mes).padStart(2, '0')}`,
        [
          { key: 'numero_socio', label: 'N° Socio' },
          { key: 'dni',          label: 'DNI' },
          { key: 'apellido',     label: 'Apellido' },
          { key: 'nombre',       label: 'Nombre' },
          { key: 'actividad',    label: 'Actividad' },
          { key: 'categoria',    label: 'Categoría' },
          { key: 'telefono',     label: 'Teléfono' },
          { key: 'fecha_ingreso',label: 'Fecha ingreso' }
        ],
        r.rows
      );

    } catch (e) {
      console.error('❌ export excel impagos-mes', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// 5) Ingresos vs Gastos por año (cuotas + otros ingresos)
// ===============================
router.get('/:clubId/reportes/ingresos-vs-gastos',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;

    try {
      const q = `
        WITH cuotas AS (
          SELECT
            EXTRACT(YEAR FROM pm.fecha_pago)::int AS anio,
            SUM(pm.monto) AS total
          FROM pagos_mensuales pm
          WHERE pm.club_id = $1
          GROUP BY EXTRACT(YEAR FROM pm.fecha_pago)
        ),
        otros AS (
          SELECT
            EXTRACT(YEAR FROM ig.fecha)::int AS anio,
            SUM(ig.monto) AS total
          FROM ingresos_generales ig
          WHERE ig.club_id = $1
            AND ig.activo = true
          GROUP BY EXTRACT(YEAR FROM ig.fecha)
        ),
        ingresos AS (
          SELECT
            COALESCE(c.anio, o.anio) AS anio,
            COALESCE(c.total, 0) + COALESCE(o.total, 0) AS total_ingresos
          FROM cuotas c
          FULL OUTER JOIN otros o
            ON o.anio = c.anio
        ),
        gastos AS (
          SELECT
            EXTRACT(YEAR FROM g.periodo)::int AS anio,
            SUM(g.monto) AS total_gastos
          FROM gastos g
          WHERE g.club_id = $1
            AND g.activo = true
          GROUP BY EXTRACT(YEAR FROM g.periodo)
        )
        SELECT
          COALESCE(i.anio, g.anio) AS anio,
          COALESCE(i.total_ingresos, 0) AS ingresos,
          COALESCE(g.total_gastos, 0)   AS gastos
        FROM ingresos i
        FULL OUTER JOIN gastos g
          ON g.anio = i.anio
        ORDER BY anio;
      `;

      const r = await db.query(q, [clubId]);

      const rows = r.rows.map(row => ({
        anio: row.anio,
        ingresos: Number(row.ingresos),
        gastos: Number(row.gastos),
        _hasChildren: true
      }));

      res.json({
        ok: true,
        title: 'Ingresos vs Gastos por año',
        description: 'Totales anuales de ingresos y gastos. Hacé clic en un año para ver el detalle por mes.',
        columns: [
          { key: 'anio',     label: 'Año' },
          { key: 'ingresos', label: 'Ingresos (ARS)' },
          { key: 'gastos',   label: 'Gastos (ARS)' }
        ],
        rows
      });

    } catch (e) {
      console.error('❌ ingresos-vs-gastos (anual)', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);


// ===============================
// DETALLE: Ingresos vs Gastos → meses
// GET /club/:clubId/reportes/ingresos-vs-gastos/meses?anio=2024
// ===============================
router.get(
  '/:clubId/reportes/ingresos-vs-gastos/meses',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);

    if (!anio) {
      return res.status(400).json({ ok: false, error: 'Falta parámetro anio' });
    }

    const MESES = [
      'Enero','Febrero','Marzo','Abril','Mayo','Junio',
      'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
    ];

    try {
      const q = `
        WITH cuotas AS (
          SELECT
            EXTRACT(MONTH FROM pm.fecha_pago)::int AS mes_num,
            SUM(pm.monto) AS total
          FROM pagos_mensuales pm
          WHERE pm.club_id = $1
            AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
          GROUP BY EXTRACT(MONTH FROM pm.fecha_pago)
        ),
        otros AS (
          SELECT
            EXTRACT(MONTH FROM ig.fecha)::int AS mes_num,
            SUM(ig.monto) AS total
          FROM ingresos_generales ig
          WHERE ig.club_id = $1
            AND ig.activo = true
            AND EXTRACT(YEAR FROM ig.fecha) = $2
          GROUP BY EXTRACT(MONTH FROM ig.fecha)
        ),
        ingresos AS (
          SELECT
            COALESCE(c.mes_num, o.mes_num) AS mes_num,
            COALESCE(c.total, 0) + COALESCE(o.total, 0) AS total_ingresos
          FROM cuotas c
          FULL OUTER JOIN otros o
            ON o.mes_num = c.mes_num
        ),
        gastos AS (
          SELECT
            EXTRACT(MONTH FROM g.periodo)::int AS mes_num,
            SUM(g.monto) AS total_gastos
          FROM gastos g
          WHERE g.club_id = $1
            AND g.activo = true
            AND EXTRACT(YEAR FROM g.periodo) = $2
          GROUP BY EXTRACT(MONTH FROM g.periodo)
        )
        SELECT
          COALESCE(i.mes_num, g.mes_num) AS mes_num,
          COALESCE(i.total_ingresos, 0) AS ingresos,
          COALESCE(g.total_gastos, 0) AS gastos
        FROM ingresos i
        FULL OUTER JOIN gastos g
          ON g.mes_num = i.mes_num
        ORDER BY mes_num;
      `;

      const r = await db.query(q, [clubId, anio]);

      res.json({
        ok: true,
        rows: r.rows.map(row => ({
          mes: MESES[row.mes_num - 1],
          ingresos: Number(row.ingresos),
          gastos: Number(row.gastos)
        }))
      });

    } catch (e) {
      console.error('❌ ingresos-vs-gastos/meses', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

async function getIngresosPorTipo(clubId, { desde, hasta }) {
  const where = ['pm.club_id = $1'];
  const params = [clubId];
  let p = 2;

  if (desde) {
    where.push(`pm.fecha_pago >= $${p++}`);
    params.push(desde);
  }
  if (hasta) {
    where.push(`pm.fecha_pago <= $${p++}`);
    params.push(hasta);
  }

  const q = `
    WITH cuotas AS (
      SELECT
        'Cuotas'::text AS tipo,
        SUM(pm.monto) AS total
      FROM pagos_mensuales pm
      WHERE ${where.join(' AND ')}
      GROUP BY tipo
    ),
    otros AS (
      SELECT
        COALESCE(ti.nombre, 'Otros') AS tipo,
        SUM(ig.monto) AS total
      FROM ingresos_generales ig
      LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
      WHERE ig.club_id = $1
        AND ig.activo = true
        ${desde ? `AND ig.fecha >= $${p++}` : ''}
        ${hasta ? `AND ig.fecha <= $${p++}` : ''}
      GROUP BY tipo
    ),
    unidos AS (
      SELECT * FROM cuotas
      UNION ALL
      SELECT * FROM otros
    )
    SELECT tipo, SUM(total) AS total
    FROM unidos
    GROUP BY tipo
    ORDER BY tipo;
  `;

  const r = await db.query(q, params);
  return r.rows;
}

// ============================================================
// EXPORT: Ingresos por Tipo (RANGO DE FECHAS)
// ============================================================

// PDF
router.get(
  '/:clubId/reportes/ingresos-por-tipo/export/pdf',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;

    const rows = await getIngresosPorTipo(clubId, req.query);

    sendPDF(
      res,
      'Ingresos_por_Tipo',
      [
        { key: 'tipo', label: 'Tipo' },
        { key: 'total', label: 'Total (ARS)' }
      ],
      rows
    );
  }
);

// EXCEL
router.get(
  '/:clubId/reportes/ingresos-por-tipo/export/excel',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;

    const rows = await getIngresosPorTipo(clubId, req.query);

    await sendExcel(
      res,
      'Ingresos_por_Tipo',
      [
        { key: 'tipo', label: 'Tipo' },
        { key: 'total', label: 'Total (ARS)' }
      ],
      rows
    );
  }
);


// ===============================
// Ingresos por Tipo de ingreso (vista por AÑO)
// GET /club/:clubId/reportes/ingresos-por-tipo
// ===============================
router.get(
  '/:clubId/reportes/ingresos-por-tipo',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;

    try {
      const q = `
  WITH cuotas AS (
    SELECT
      EXTRACT(YEAR FROM pm.fecha_pago)::int AS anio,
      'Cuotas'::text AS tipo,
      SUM(pm.monto) AS total
    FROM pagos_mensuales pm
    WHERE pm.club_id = $1
    GROUP BY EXTRACT(YEAR FROM pm.fecha_pago)
  ),
  otros AS (
    SELECT
      EXTRACT(YEAR FROM ig.fecha)::int AS anio,
      COALESCE(ti.nombre, 'Otros') AS tipo,
      SUM(ig.monto) AS total
    FROM ingresos_generales ig
    LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
    WHERE ig.club_id = $1
      AND ig.activo = true
    GROUP BY EXTRACT(YEAR FROM ig.fecha), tipo
  ),
  unificados AS (
    SELECT * FROM cuotas
    UNION ALL
    SELECT * FROM otros
  )
  SELECT
    anio,
    SUM(total) AS total_ingresos
  FROM unificados
  GROUP BY anio
  ORDER BY anio;
`;

      const r = await db.query(q, [clubId]);

      const rows = r.rows.map(row => ({
        anio: row.anio,
        ingresos: Number(row.total_ingresos),
        _hasChildren: true
      }));

      res.json({
        ok: true,
        title: 'Ingresos por Tipo de ingreso',
        description:
          'Totales agrupados por año. Hacé clic en un año para ver los montos por mes.',
        columns: [
          { key: 'anio',     label: 'Año' },
          { key: 'ingresos', label: 'Total (ARS)' }
        ],
        rows
      });

    } catch (e) {
      console.error('❌ ingresos-por-tipo', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// DETALLE: Ingresos por Tipo → MESES
// GET /club/:clubId/reportes/ingresos-por-tipo/meses?anio=2024
// ===============================
router.get(
  '/:clubId/reportes/ingresos-por-tipo/meses',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);

    if (!anio)
      return res.status(400).json({ ok: false, error: 'Falta parámetro anio' });

    const MESES = [
      'Enero','Febrero','Marzo','Abril','Mayo','Junio',
      'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
    ];

    try {
      const q = `
  WITH cuotas AS (
    SELECT
      EXTRACT(MONTH FROM pm.fecha_pago)::int AS mes,
      'Cuotas'::text AS tipo,
      SUM(pm.monto) AS total
    FROM pagos_mensuales pm
    WHERE pm.club_id = $1 AND pm.anio = $2
    GROUP BY EXTRACT(MONTH FROM pm.fecha_pago)
  ),
  otros AS (
    SELECT
      EXTRACT(MONTH FROM ig.fecha)::int AS mes,
      COALESCE(ti.nombre, 'Otros') AS tipo,
      SUM(ig.monto) AS total
    FROM ingresos_generales ig
    LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
    WHERE ig.club_id = $1
      AND ig.activo = true
      AND EXTRACT(YEAR FROM ig.fecha) = $2
    GROUP BY EXTRACT(MONTH FROM ig.fecha), tipo
  ),
  unidos AS (
    SELECT * FROM cuotas
    UNION ALL
    SELECT * FROM otros
  )
  SELECT
    mes,
    SUM(total) AS total_mes
  FROM unidos
  GROUP BY mes
  ORDER BY mes;
`;

      const r = await db.query(q, [clubId, anio]);

      res.json({
        ok: true,
        rows: r.rows.map(row => ({
          mes: MESES[row.mes - 1],
          total: Number(row.total_mes),
          mes_num: row.mes,
          _hasChildren: true
        }))
      });

    } catch (e) {
      console.error('❌ ingresos-por-tipo/meses', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);


// ===============================
// DETALLE: Ingresos por Tipo → TIPOS dentro del mes
// GET /club/:clubId/reportes/ingresos-por-tipo/tipos?anio=2024&mes=3
// ===============================
router.get(
  '/:clubId/reportes/ingresos-por-tipo/tipos',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);

    if (!anio || !mes)
      return res.status(400).json({ ok: false, error: 'Faltan parámetros' });

    try {
      const q = `
        WITH cuotas AS (
  SELECT
    'Cuotas'::text AS tipo,
    SUM(pm.monto) AS total
  FROM pagos_mensuales pm
  WHERE pm.club_id = $1
    AND pm.fecha_pago IS NOT NULL
    AND EXTRACT(YEAR  FROM pm.fecha_pago) = $2
    AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
  GROUP BY tipo
),

        otros AS (
          SELECT
            COALESCE(ti.nombre, 'Otros') AS tipo,
            SUM(ig.monto) AS total
          FROM ingresos_generales ig
          LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
          WHERE ig.club_id = $1
            AND ig.activo = true
            AND EXTRACT(YEAR FROM ig.fecha) = $2
            AND EXTRACT(MONTH FROM ig.fecha) = $3
          GROUP BY tipo
        ),
        unidos AS (
          SELECT * FROM cuotas
          UNION ALL
          SELECT * FROM otros
        )
        SELECT tipo, SUM(total) AS total
        FROM unidos
        GROUP BY tipo
        ORDER BY tipo;
      `;

      const r = await db.query(q, [clubId, anio, mes]);

      res.json({ ok: true, rows: r.rows });

    } catch (e) {
      console.error('❌ ingresos-por-tipo/tipos', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// Gastos por Tipo de gasto (vista por AÑO)
// GET /club/:clubId/reportes/gastos-por-tipo
// ===============================
router.get(
  '/:clubId/reportes/gastos-por-tipo',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;

    try {
      const q = `
        SELECT
          EXTRACT(YEAR FROM g.periodo)::int AS anio,
          SUM(g.monto) AS total
        FROM gastos g
        WHERE g.club_id = $1
          AND g.activo = true
        GROUP BY EXTRACT(YEAR FROM g.periodo)
        ORDER BY anio;
      `;

      const r = await db.query(q, [clubId]);

      const rows = r.rows.map(row => ({
        anio: row.anio,
        total: Number(row.total),
        _hasChildren: true
      }));

      res.json({
        ok: true,
        title: 'Gastos por Tipo de gasto',
        description: 'Totales anuales de gastos. Hacé clic en un año para ver los montos por mes.',
        columns: [
          { key: 'anio',  label: 'Año' },
          { key: 'total', label: 'Total (ARS)' }
        ],
        rows
      });
    } catch (e) {
      console.error('❌ reporte gastos-por-tipo (anual)', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// DETALLE: Gastos por Tipo → MESES
// GET /club/:clubId/reportes/gastos-por-tipo/meses?anio=2024
// ===============================
router.get(
  '/:clubId/reportes/gastos-por-tipo/meses',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);

    if (!anio) {
      return res.status(400).json({ ok: false, error: 'Falta parámetro anio' });
    }

    const MESES = [
      'Enero','Febrero','Marzo','Abril','Mayo','Junio',
      'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
    ];

    try {
      const q = `
        SELECT
          EXTRACT(MONTH FROM g.periodo)::int AS mes,
          SUM(g.monto) AS total
        FROM gastos g
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
        GROUP BY EXTRACT(MONTH FROM g.periodo)
        ORDER BY mes;
      `;

      const r = await db.query(q, [clubId, anio]);

      res.json({
        ok: true,
        rows: r.rows.map(row => ({
          mes: MESES[row.mes - 1],
          total: Number(row.total),
          mes_num: row.mes,
          _hasChildren: true
        }))
      });
    } catch (e) {
      console.error('❌ gastos-por-tipo/meses', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// DETALLE: Gastos por Tipo → TIPOS dentro del mes
// GET /club/:clubId/reportes/gastos-por-tipo/tipos?anio=2024&mes=3
// ===============================
router.get(
  '/:clubId/reportes/gastos-por-tipo/tipos',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({ ok: false, error: 'Faltan parámetros' });
    }

    try {
      const q = `
        SELECT
          COALESCE(tg.nombre, 'Sin tipo') AS tipo_gasto,
          SUM(g.monto) AS total
        FROM gastos g
        LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
          AND EXTRACT(MONTH FROM g.periodo) = $3
        GROUP BY COALESCE(tg.nombre, 'Sin tipo')
        ORDER BY tipo_gasto;
      `;

      const r = await db.query(q, [clubId, anio, mes]);

      res.json({ ok: true, rows: r.rows });
    } catch (e) {
      console.error('❌ gastos-por-tipo/tipos', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);
// ===============================
// Gastos por Responsable por mes (vista por AÑO)
// GET /club/:clubId/reportes/gastos-responsable-mes
// ===============================
router.get(
  '/:clubId/reportes/gastos-responsable-mes',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;

    try {
      const q = `
        SELECT
          EXTRACT(YEAR FROM g.periodo)::int AS anio,
          SUM(g.monto) AS total
        FROM gastos g
        WHERE g.club_id = $1
          AND g.activo = true
        GROUP BY EXTRACT(YEAR FROM g.periodo)
        ORDER BY anio;
      `;

      const r = await db.query(q, [clubId]);

      const rows = r.rows.map(row => ({
        anio: row.anio,
        total: Number(row.total),
        _hasChildren: true
      }));

      res.json({
        ok: true,
        title: 'Gastos por Responsable por mes',
        description: 'Totales anuales de gastos. Hacé clic en un año para ver los montos por mes.',
        columns: [
          { key: 'anio',  label: 'Año' },
          { key: 'total', label: 'Total (ARS)' }
        ],
        rows
      });
    } catch (e) {
      console.error('❌ reporte gastos-responsable-mes (anual)', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }	
);

// ===============================
// DETALLE: Gastos por Responsable → MESES
// GET /club/:clubId/reportes/gastos-responsable-mes/meses?anio=2024
// ===============================
router.get(
  '/:clubId/reportes/gastos-responsable-mes/meses',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);

    if (!anio) {
      return res.status(400).json({ ok: false, error: 'Falta parámetro anio' });
    }

    const MESES = [
      'Enero','Febrero','Marzo','Abril','Mayo','Junio',
      'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
    ];

    try {
      const q = `
        SELECT
          EXTRACT(MONTH FROM g.periodo)::int AS mes,
          SUM(g.monto) AS total
        FROM gastos g
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
        GROUP BY EXTRACT(MONTH FROM g.periodo)
        ORDER BY mes;
      `;

      const r = await db.query(q, [clubId, anio]);

      res.json({
        ok: true,
        rows: r.rows.map(row => ({
          mes: MESES[row.mes - 1],
          total: Number(row.total),
          mes_num: row.mes,
          _hasChildren: true
        }))
      });
    } catch (e) {
      console.error('❌ gastos-responsable-mes/meses', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// DETALLE: Gastos por Responsable → RESPONSABLES dentro del mes
// GET /club/:clubId/reportes/gastos-responsable-mes/responsables?anio=2024&mes=3
// ===============================
router.get(
  '/:clubId/reportes/gastos-responsable-mes/responsables',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({ ok: false, error: 'Faltan parámetros' });
    }

    try {
      const q = `
        SELECT
          COALESCE(rg.nombre, 'Sin responsable') AS responsable,
          SUM(g.monto) AS total
        FROM gastos g
        LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
          AND EXTRACT(MONTH FROM g.periodo) = $3
        GROUP BY COALESCE(rg.nombre, 'Sin responsable')
        ORDER BY responsable;
      `;

      const r = await db.query(q, [clubId, anio, mes]);

      res.json({ ok: true, rows: r.rows });
    } catch (e) {
      console.error('❌ gastos-responsable-mes/responsables', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ============================================================
// DETALLES DE REPORTES
// ------------------------------------------------------------
// Todas devuelven:
// { ok:true, rows:[... ] }
// y pueden ser usadas por el modal de detalle en reportes.js
// ============================================================


// 1) DETALLE: socios por actividad
// GET /club/:clubId/reportes/socios-actividad/detalle?actividad=Fútbol&activo=1
router.get('/:clubId/reportes/socios-actividad/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { actividad = '', activo = '' } = req.query;

  try {
    const where = ['club_id = $1'];
    const params = [clubId];
    let p = 2;

    if (actividad) {
      where.push(`actividad = $${p++}`);
      params.push(actividad);
    }
    if (activo !== '') {
      where.push(`activo = $${p++}`);
      params.push(activo === '1');
    }

    const q = `
      SELECT
        id,
        numero_socio,
        dni,
        nombre,
        apellido,
        actividad,
        categoria,
        telefono,
        fecha_ingreso
      FROM socios
      WHERE ${where.join(' AND ')}
      ORDER BY actividad, apellido, nombre
    `;

    const r = await db.query(q, params);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle socios-actividad', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 2) DETALLE: socios por actividad / categoría
// GET /club/:clubId/reportes/socios-actividad-categoria/detalle?actividad=Fútbol&categoria=Menores&activo=1
router.get('/:clubId/reportes/socios-actividad-categoria/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { actividad = '', categoria = '', activo = '' } = req.query;

  try {
    const where = ['club_id = $1'];
    const params = [clubId];
    let p = 2;

    if (actividad) {
      where.push(`actividad = $${p++}`);
      params.push(actividad);
    }
    if (categoria) {
      where.push(`categoria = $${p++}`);
      params.push(categoria);
    }
    if (activo !== '') {
      where.push(`activo = $${p++}`);
      params.push(activo === '1');
    }

    const q = `
      SELECT
        id,
        numero_socio,
        dni,
        nombre,
        apellido,
        actividad,
        categoria,
        telefono,
        fecha_ingreso
      FROM socios
      WHERE ${where.join(' AND ')}
      ORDER BY actividad, categoria, apellido, nombre
    `;

    const r = await db.query(q, params);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle socios-actividad-categoria', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 3) DETALLE: socios nuevos por mes (fecha_ingreso)
// GET /club/:clubId/reportes/socios-nuevos-mes/detalle?anio=2026&mes=3
router.get('/:clubId/reportes/socios-nuevos-mes/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);
  const mes = Number(req.query.mes);

  if (!anio || !mes) {
    return res.status(400).json({ ok: false, error: 'anio y mes son obligatorios' });
  }

  try {
    const q = `
      SELECT
        id,
        numero_socio,
        dni,
        nombre,
        apellido,
        actividad,
        categoria,
        telefono,
        fecha_ingreso
      FROM socios
      WHERE club_id = $1
        AND fecha_ingreso IS NOT NULL
        AND EXTRACT(YEAR FROM fecha_ingreso) = $2
        AND EXTRACT(MONTH FROM fecha_ingreso) = $3
      ORDER BY fecha_ingreso, apellido, nombre
    `;
const r = await db.query(q, [clubId, anio, mes]);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle socios-nuevos-mes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// ===============================
// SOCIOS QUE SE LOGUEARON EN LA APP (al menos una vez)
// GET /club/:clubId/reportes/socios-logueados
// ===============================
router.get('/:clubId/reportes/socios-logueados', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;

  try {
    const q = `
      SELECT COUNT(*)::int AS total
      FROM socios
      WHERE club_id = $1
        AND ultimo_login_app IS NOT NULL
    `;
    const r = await db.query(q, [clubId]);

    res.json({
      ok: true,
      total: r.rows[0]?.total || 0
    });
  } catch (e) {
    console.error('❌ reporte socios-logueados', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// ===============================
// DETALLE: socios que se loguearon en la app
// GET /club/:clubId/reportes/socios-logueados/detalle
// ===============================
router.get('/:clubId/reportes/socios-logueados/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;

  try {
    const q = `
      SELECT
        id,
        numero_socio,
        dni,
        nombre,
        apellido,
        telefono,
        ultimo_login_app
      FROM socios
      WHERE club_id = $1
        AND ultimo_login_app IS NOT NULL
      ORDER BY ultimo_login_app DESC
    `;
    const r = await db.query(q, [clubId]);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle socios-logueados', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 4) DETALLE: ingreso por fecha de pago
// GET /club/:clubId/reportes/ingreso-fecha-pago/detalle?fecha=2026-03-01&actividad=Fútbol&categoria=Mayores
router.get('/:clubId/reportes/ingreso-fecha-pago/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { fecha, actividad = '', categoria = '' } = req.query;

  if (!fecha) {
    return res.status(400).json({ ok: false, error: 'fecha es obligatoria' });
  }

  try {
    const where = ['pm.club_id = $1', 'pm.fecha_pago::date = $2::date'];
    const params = [clubId, fecha];
    let p = 3;

    if (actividad) {
      where.push(`s.actividad = $${p++}`);
      params.push(actividad);
    }
    if (categoria) {
      where.push(`s.categoria = $${p++}`);
      params.push(categoria);
    }

    const q = `
      SELECT
        pm.id,
        pm.anio,
        pm.mes,
        pm.monto,
        pm.fecha_pago,
        s.numero_socio,
        s.dni,
        s.nombre,
        s.apellido,
        s.actividad,
        s.categoria
      FROM pagos_mensuales pm
      JOIN socios s ON s.id = pm.socio_id
      WHERE ${where.join(' AND ')}
      ORDER BY s.apellido, s.nombre, pm.mes
    `;
    const r = await db.query(q, params);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle ingreso-fecha-pago', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 5) DETALLE: ingreso por mes pagado
// GET /club/:clubId/reportes/ingreso-mes-pagado/detalle?anio=2026&mes=3&actividad=Fútbol&categoria=Mayores
router.get('/:clubId/reportes/ingreso-mes-pagado/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);
  const mes = Number(req.query.mes);
  const { actividad = '', categoria = '' } = req.query;

  if (!anio || !mes) {
    return res.status(400).json({ ok: false, error: 'anio y mes son obligatorios' });
  }

  try {
    const where = ['pm.club_id = $1', 'pm.anio = $2', 'pm.mes = $3'];
    const params = [clubId, anio, mes];
    let p = 4;

    if (actividad) {
      where.push(`s.actividad = $${p++}`);
      params.push(actividad);
    }
    if (categoria) {
      where.push(`s.categoria = $${p++}`);
      params.push(categoria);
    }

    const q = `
      SELECT
        pm.id,
        pm.anio,
        pm.mes,
        pm.monto,
        pm.fecha_pago,
        s.numero_socio,
        s.dni,
        s.nombre,
        s.apellido,
        s.actividad,
        s.categoria
      FROM pagos_mensuales pm
      JOIN socios s ON s.id = pm.socio_id
      WHERE ${where.join(' AND ')}
      ORDER BY s.apellido, s.nombre
    `;
    const r = await db.query(q, params);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle ingreso-mes-pagado', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 6) DETALLE: ingresos vs gastos por mes
// GET /club/:clubId/reportes/ingresos-vs-gastos/detalle?anio=2026&mes=3&tipo=ingresos|gastos|todos
router.get('/:clubId/reportes/ingresos-vs-gastos/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);
  const mes = Number(req.query.mes);
  const tipo = (req.query.tipo || 'todos').toString().toLowerCase();

  if (!anio || !mes) {
    return res.status(400).json({ ok: false, error: 'anio y mes son obligatorios' });
  }

  try {
    const result = {};

    if (tipo === 'ingresos' || tipo === 'todos') {
      const qIngCuotas = `
  SELECT
    'Cuota'::text AS origen,
    pm.id,
    pm.anio,
    pm.mes,
    pm.monto,
    pm.fecha_pago,
    COALESCE(pm.socio_numero, s.numero_socio) AS numero_socio,
    COALESCE(pm.socio_nombre, s.nombre)       AS nombre,
    COALESCE(pm.socio_apellido, s.apellido)   AS apellido,
    s.actividad,
    s.categoria
  FROM pagos_mensuales pm
  LEFT JOIN socios s ON s.id = pm.socio_id
  WHERE pm.club_id = $1
  AND pm.anio = $2
  AND pm.mes = $3
`;

      const qIngOtros = `
        SELECT
          COALESCE(ti.nombre, 'Otro ingreso') AS origen,
          ig.id,
          EXTRACT(YEAR FROM ig.fecha)::int AS anio,
          EXTRACT(MONTH FROM ig.fecha)::int AS mes,
          ig.monto,
          ig.fecha AS fecha_pago,
          COALESCE(gs.numero_socio, ts.numero_socio) AS numero_socio,
          COALESCE(gs.nombre, ts.nombre, NULLIF(BTRIM(tr.nombre_referencia), '')) AS nombre,
          COALESCE(gs.apellido, ts.apellido) AS apellido,
          NULL::text AS actividad,
          NULL::text AS categoria
        FROM ingresos_generales ig
        LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
        LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
LEFT JOIN socios ts ON ts.id = tr.socio_id
LEFT JOIN socios gs ON gs.id = ig.socio_id
        WHERE ig.club_id = $1
          AND ig.activo = true
          AND EXTRACT(YEAR FROM ig.fecha) = $2
          AND EXTRACT(MONTH FROM ig.fecha) = $3
      `;

      const [rCuotas, rOtros] = await Promise.all([
        db.query(qIngCuotas, [clubId, anio, mes]),
        db.query(qIngOtros, [clubId, anio, mes])
      ]);

      result.ingresos = rCuotas.rows.concat(rOtros.rows);
    }

    if (tipo === 'gastos' || tipo === 'todos') {
      const qGastos = `
        SELECT
          g.id,
          g.periodo,
          g.fecha_gasto,
          g.monto,
          g.descripcion,
          COALESCE(tg.nombre, 'Sin tipo') AS tipo_gasto,
          COALESCE(rg.nombre, 'Sin responsable') AS responsable
        FROM gastos g
        LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
        LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
          AND EXTRACT(MONTH FROM g.periodo) = $3
        ORDER BY g.fecha_gasto
      `;
      const rGastos = await db.query(qGastos, [clubId, anio, mes]);
      result.gastos = rGastos.rows;
    }

    res.json({ ok: true, rows: result });
  } catch (e) {
    console.error('❌ detalle ingresos-vs-gastos', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ============================================================
// EXPORT: Ingresos vs Gastos (DETALLE POR RANGO DE FECHAS) – EXCEL
// GET /club/:clubId/reportes/ingresos-vs-gastos/export/excel?desde=YYYY-MM-DD&hasta=YYYY-MM-DD
// Columnas: Fecha | Tipo (Ingreso/Gasto) | Tipo de Ingreso/Gasto | Monto | Cuenta | Observación
// Incluye: ingresos_generales + pagos_mensuales (cuotas) + gastos
// ============================================================

function isISODate(d) {
  return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
}

async function getMovsIngGastoRange(clubId, desde, hasta) {
  const q = `
    SELECT * FROM (
      -- Ingresos generales
      SELECT
        ig.fecha::date AS fecha,
        'Ingreso'::text AS tipo,
        COALESCE(ti.nombre, 'Otro ingreso') AS tipo_item,
        ig.monto::numeric AS monto,
        COALESCE(ig.cuenta, '') AS cuenta,
        COALESCE(ig.observacion, '') AS observacion,
        COALESCE(CASE
            WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
            WHEN tr.id IS NULL THEN NULL
            WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
            ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
          END, '') AS socio
      FROM ingresos_generales ig
      LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
      LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
      LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
      LEFT JOIN socios ts ON ts.id = tr.socio_id
      LEFT JOIN socios gs ON gs.id = ig.socio_id
      WHERE ig.club_id = $1
        AND ig.activo = true
        AND ig.fecha::date >= $2::date
        AND ig.fecha::date <= $3::date

      UNION ALL

      -- Cuotas sociales (pagos mensuales)
      SELECT
        pm.fecha_pago::date AS fecha,
        'Ingreso'::text AS tipo,
        'Cuota social'::text AS tipo_item,
        pm.monto::numeric AS monto,
        COALESCE(pm.cuenta, '') AS cuenta,
        (
          'Socio: ' ||
          TRIM(
            COALESCE(pm.socio_apellido, s.apellido, '') || ' ' ||
            COALESCE(pm.socio_nombre, s.nombre, '')
          ) ||
          CASE
            WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN ''
            ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')'
          END ||
          ' - Cuota ' || pm.mes || '/' || pm.anio
        )::text AS observacion,
        COALESCE(NULLIF(BTRIM(
              COALESCE(COALESCE(pm.socio_apellido, s.apellido), '') || ' ' || COALESCE(COALESCE(pm.socio_nombre, s.nombre), '')
            ) || CASE WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN '' ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')' END, ''), '') AS socio
      FROM pagos_mensuales pm
      LEFT JOIN socios s ON s.id = pm.socio_id
      WHERE pm.club_id = $1
        AND pm.fecha_pago IS NOT NULL
        AND pm.fecha_pago::date >= $2::date
        AND pm.fecha_pago::date <= $3::date

      UNION ALL

      -- Gastos
      SELECT
        g.fecha_gasto::date AS fecha,
        'Gasto'::text AS tipo,
        COALESCE(tg.nombre, 'Sin tipo') AS tipo_item,
        g.monto::numeric AS monto,
        COALESCE(g.cuenta, rg.nombre, 'Sin cuenta') AS cuenta,
        COALESCE(g.descripcion, '') AS observacion,
        ''::text AS socio
      FROM gastos g
      LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
      LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
      WHERE g.club_id = $1
        AND g.activo = true
        AND g.fecha_gasto::date >= $2::date
        AND g.fecha_gasto::date <= $3::date
    ) t
    ORDER BY fecha ASC, tipo ASC, tipo_item ASC;
  `;

  const r = await db.query(q, [clubId, desde, hasta]);
  return r.rows || [];
}

router.get(
  '/:clubId/reportes/ingresos-vs-gastos/export/excel',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;
      const { desde = '', hasta = '' } = req.query;

      if (!isISODate(desde) || !isISODate(hasta)) {
        return res.status(400).json({
          ok: false,
          error: 'Parámetros inválidos. Use desde y hasta con formato YYYY-MM-DD'
        });
      }

      if (desde > hasta) {
        return res.status(400).json({
          ok: false,
          error: 'La fecha "desde" no puede ser mayor que "hasta"'
        });
      }

      const rows = await getMovsIngGastoRange(clubId, desde, hasta);

      return sendExcel(
        res,
        `Ingresos_vs_Gastos_Detalle_${desde}_a_${hasta}`,
        [
          { key: 'fecha', label: 'Fecha' },
          { key: 'tipo', label: 'Tipo (Ingreso/Gasto)' },
          { key: 'tipo_item', label: 'Tipo de Ingreso/Gasto' },
          { key: 'monto', label: 'Monto' },
          { key: 'cuenta', label: 'Cuenta' },
          { key: 'socio', label: 'Socio' },
          { key: 'observacion', label: 'Observación' }
        ],
        rows
      );
    } catch (e) {
      console.error('❌ export excel ingresos-vs-gastos rango', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);


// 7) DETALLE: ingresos por tipo (incluye cuotas)
// GET /club/:clubId/reportes/ingresos-por-tipo/detalle?anio=2026&tipo=Cuotas|Cantina|Sponsor...
router.get('/:clubId/reportes/ingresos-por-tipo/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);
  const tipo = (req.query.tipo || '').toString();

  if (!anio || !tipo) {
    return res.status(400).json({ ok: false, error: 'anio y tipo son obligatorios' });
  }

  try {
    if (tipo === 'Cuotas') {
      // detalle de pagos mensuales
      const q = `
        SELECT
          pm.id,
          pm.anio,
          pm.mes,
          pm.monto,
          pm.fecha_pago,
          s.numero_socio,
          s.dni,
          s.nombre,
          s.apellido,
          s.actividad,
          s.categoria
        FROM pagos_mensuales pm
        JOIN socios s ON s.id = pm.socio_id
        WHERE pm.club_id = $1
          AND pm.anio = $2
        ORDER BY pm.anio, pm.mes, s.apellido, s.nombre
      `;
      const r = await db.query(q, [clubId, anio]);
      return res.json({ ok: true, rows: r.rows });
    }

    // otros tipos: ingresos_generales
    const qOtros = `
      SELECT
        ig.id,
        ig.fecha,
        ig.monto,
        ig.observacion,
        COALESCE(ti.nombre, 'Otro ingreso') AS tipo_ingreso
      FROM ingresos_generales ig
      LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
      WHERE ig.club_id = $1
        AND ig.activo = true
        AND EXTRACT(YEAR FROM ig.fecha) = $2
        AND COALESCE(ti.nombre, 'Otro ingreso') = $3
      ORDER BY ig.fecha DESC
    `;
    const r2 = await db.query(qOtros, [clubId, anio, tipo]);
    res.json({ ok: true, rows: r2.rows });
  } catch (e) {
    console.error('❌ detalle ingresos-por-tipo', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 8) DETALLE: gastos por tipo de gasto
// GET /club/:clubId/reportes/gastos-por-tipo/detalle?anio=2026&tipo_gasto=Luz
router.get('/:clubId/reportes/gastos-por-tipo/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);
  const tipo_gasto = (req.query.tipo_gasto || '').toString();

  if (!anio || !tipo_gasto) {
    return res.status(400).json({ ok: false, error: 'anio y tipo_gasto son obligatorios' });
  }

  try {
    const q = `
      SELECT
        g.id,
        g.periodo,
        g.fecha_gasto,
        g.monto,
        g.descripcion,
        COALESCE(tg.nombre, 'Sin tipo') AS tipo_gasto,
        COALESCE(rg.nombre, 'Sin responsable') AS responsable
      FROM gastos g
      LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
      LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
      WHERE g.club_id = $1
        AND g.activo = true
        AND EXTRACT(YEAR FROM g.periodo) = $2
        AND COALESCE(tg.nombre, 'Sin tipo') = $3
      ORDER BY g.periodo, g.fecha_gasto
    `;
    const r = await db.query(q, [clubId, anio, tipo_gasto]);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle gastos-por-tipo', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// 9) DETALLE: gastos por responsable x mes
// GET /club/:clubId/reportes/gastos-responsable-mes/detalle?anio=2026&mes=3&responsable=Juan%20Pérez
router.get('/:clubId/reportes/gastos-responsable-mes/detalle', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const anio = Number(req.query.anio);
  const mes = Number(req.query.mes);
  const responsable = (req.query.responsable || '').toString();

  if (!anio || !mes || !responsable) {
    return res.status(400).json({ ok: false, error: 'anio, mes y responsable son obligatorios' });
  }

  try {
    const q = `
      SELECT
        g.id,
        g.periodo,
        g.fecha_gasto,
        g.monto,
        g.descripcion,
        COALESCE(tg.nombre, 'Sin tipo') AS tipo_gasto,
        COALESCE(rg.nombre, 'Sin responsable') AS responsable
      FROM gastos g
      LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
      LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
      WHERE g.club_id = $1
        AND g.activo = true
        AND EXTRACT(YEAR FROM g.periodo) = $2
        AND EXTRACT(MONTH FROM g.periodo) = $3
        AND COALESCE(rg.nombre, 'Sin responsable') = $4
      ORDER BY g.fecha_gasto
    `;
    const r = await db.query(q, [clubId, anio, mes, responsable]);
    res.json({ ok: true, rows: r.rows });
  } catch (e) {
    console.error('❌ detalle gastos-responsable-mes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});
// ===============================
// Ingresos totales por responsable (cuenta)
// Suma ingresos_generales + pagos_mensuales
// GET /club/:clubId/reportes/ingresos-por-responsable?anio=2026&mes=3
// ===============================
router.get(
  '/:clubId/reportes/ingresos-por-responsable',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({ ok: false, error: 'anio y mes son obligatorios' });
    }

    try {
      // 1) Ingresos generales (manuales)
      const q1 = `
        SELECT
          ${cuentaAgrupadaSQL('ig.cuenta')} AS responsable,
          SUM(ig.monto) AS total
        FROM ingresos_generales ig
        WHERE ig.club_id = $1
          AND ig.activo = true
          AND EXTRACT(YEAR FROM ig.fecha) = $2
          AND EXTRACT(MONTH FROM ig.fecha) = $3
        GROUP BY ${cuentaAgrupadaSQL('ig.cuenta')}
      `;

      // 2) Cuotas sociales (pagos_mensuales)
      const q2 = `
        SELECT
          ${cuentaAgrupadaSQL('pm.cuenta')} AS responsable,
          SUM(pm.monto) AS total
        FROM pagos_mensuales pm
        WHERE pm.club_id = $1
          AND pm.fecha_pago IS NOT NULL
          AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
          AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
        GROUP BY ${cuentaAgrupadaSQL('pm.cuenta')}
      `;

      const [r1, r2] = await Promise.all([
        db.query(q1, [clubId, anio, mes]),
        db.query(q2, [clubId, anio, mes])
      ]);

      // Unificar resultados
      const map = new Map();

      const acumular = (rows) => {
        rows.forEach(row => {
          const responsable = row.responsable;
          const total = Number(row.total || 0);
          map.set(responsable, (map.get(responsable) || 0) + total);
        });
      };

      acumular(r1.rows || []);
      acumular(r2.rows || []);

      const rows = Array.from(map.entries())
        .map(([responsable, total]) => ({ responsable, total }))
        .sort((a, b) => a.responsable.localeCompare(b.responsable));

      return res.json({ ok: true, rows });

    } catch (e) {
      console.error('❌ ingresos-por-responsable', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// INGRESOS VS GASTOS POR RESPONSABLE (MES)  (resumen)
// GET /club/:clubId/reportes/ingresos-vs-gastos-por-responsable?anio=2026&mes=3
// ===============================
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({
        ok: false,
        error: 'anio y mes son obligatorios'
      });
    }

    try {
      const qIng1 = `
        SELECT ${cuentaAgrupadaSQL('ig.cuenta')} AS responsable,
               SUM(ig.monto) AS total
        FROM ingresos_generales ig
        WHERE ig.club_id = $1
          AND ig.activo = true
          AND EXTRACT(YEAR FROM ig.fecha) = $2
          AND EXTRACT(MONTH FROM ig.fecha) = $3
        GROUP BY ${cuentaAgrupadaSQL('ig.cuenta')}
      `;

      const qIng2 = `
        SELECT ${cuentaAgrupadaSQL('pm.cuenta')} AS responsable,
               SUM(pm.monto) AS total
        FROM pagos_mensuales pm
        WHERE pm.club_id = $1
          AND pm.fecha_pago IS NOT NULL
          AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
          AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
        GROUP BY ${cuentaAgrupadaSQL('pm.cuenta')}
      `;

      const qGas = `
        SELECT COALESCE(rg.nombre,'Sin responsable') AS responsable,
               SUM(g.monto) AS total
        FROM gastos g
        LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
          AND EXTRACT(MONTH FROM g.periodo) = $3
        GROUP BY COALESCE(rg.nombre,'Sin responsable')
      `;

      const [rIng1, rIng2, rGas] = await Promise.all([
        db.query(qIng1, [clubId, anio, mes]),
        db.query(qIng2, [clubId, anio, mes]),
        db.query(qGas,  [clubId, anio, mes])
      ]);

      const map = new Map();

      const acum = (resp, field, val) => {
        if (!map.has(resp)) {
          map.set(resp, { responsable: resp, ingresos: 0, gastos: 0 });
        }
        map.get(resp)[field] += Number(val || 0);
      };

      (rIng1.rows || []).forEach(r => acum(r.responsable, 'ingresos', r.total));
      (rIng2.rows || []).forEach(r => acum(r.responsable, 'ingresos', r.total));
      (rGas.rows  || []).forEach(r => acum(r.responsable, 'gastos',   r.total));

      const rows = Array.from(map.values()).map(r => ({
        ...r,
        resultado: r.ingresos - r.gastos
      }));

      return res.json({ ok: true, rows });

    } catch (e) {
      console.error('❌ ingresos-vs-gastos-por-responsable', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ===============================
// D) DETALLE: ingresos vs gastos por responsable (para clicks)
// GET /club/:clubId/reportes/ingresos-vs-gastos-por-responsable/detalle?anio=2026&mes=4&responsable=Efectivo&tipo=ingresos|gastos|todos
// ===============================
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);
    const responsable = String(req.query.responsable || '');
    const tipo = String(req.query.tipo || 'todos').toLowerCase();

    if (!anio || !mes || !responsable) {
      return res.status(400).json({ ok: false, error: 'anio, mes y responsable son obligatorios' });
    }

    try {
      const result = {};

      // INGRESOS (responsable = cuenta)
      if (tipo === 'ingresos' || tipo === 'todos') {
        const qIngGen = `
          SELECT
            COALESCE(ti.nombre,'Otro ingreso') AS tipo_item,
            'ingreso'::text AS tipo,
            to_char(ig.fecha,'YYYY-MM') AS periodo,
            ig.monto::numeric AS monto,
            COALESCE(ig.observacion,'') AS descripcion,
            CASE
            WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
            WHEN tr.id IS NULL THEN NULL
            WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
            ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
          END AS socio
          FROM ingresos_generales ig
          LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
          LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
          LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
          LEFT JOIN socios ts ON ts.id = tr.socio_id
          LEFT JOIN socios gs ON gs.id = ig.socio_id
          WHERE ig.club_id = $1
            AND ig.activo = true
            AND EXTRACT(YEAR FROM ig.fecha) = $2
            AND EXTRACT(MONTH FROM ig.fecha) = $3
            AND ${cuentaAgrupadaSQL('ig.cuenta')} = $4
        `;

        const qCuotas = `
          SELECT
            'Cuotas'::text AS tipo_item,
            'ingreso'::text AS tipo,
            to_char(pm.fecha_pago,'YYYY-MM') AS periodo,
            pm.monto::numeric AS monto,
            ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
            NULLIF(BTRIM(
              COALESCE(COALESCE(pm.socio_apellido, s.apellido), '') || ' ' || COALESCE(COALESCE(pm.socio_nombre, s.nombre), '')
            ) || CASE WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN '' ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')' END, '') AS socio
          FROM pagos_mensuales pm
          LEFT JOIN socios s ON s.id = pm.socio_id
          WHERE pm.club_id = $1
            AND pm.fecha_pago IS NOT NULL
            AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
            AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
            AND ${cuentaAgrupadaSQL('pm.cuenta')} = $4
        `;

        const [rA, rB] = await Promise.all([
          db.query(qIngGen, [clubId, anio, mes, responsable]),
          db.query(qCuotas, [clubId, anio, mes, responsable]),
        ]);

        result.ingresos = (rA.rows || []).concat(rB.rows || []);
      }

      // GASTOS (responsable = responsables_gasto.nombre)
      if (tipo === 'gastos' || tipo === 'todos') {
        const qGas = `
          SELECT
            COALESCE(tg.nombre,'Sin tipo') AS tipo_item,
            'gasto'::text AS tipo,
            to_char(g.periodo,'YYYY-MM') AS periodo,
            g.monto::numeric AS monto,
            COALESCE(g.descripcion,'') AS descripcion
          FROM gastos g
          LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
          LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
          WHERE g.club_id = $1
            AND g.activo = true
            AND EXTRACT(YEAR FROM g.periodo) = $2
            AND EXTRACT(MONTH FROM g.periodo) = $3
            AND COALESCE(rg.nombre,'Sin responsable') = $4
        `;

        const rG = await db.query(qGas, [clubId, anio, mes, responsable]);
        result.gastos = rG.rows || [];
      }

      return res.json({ ok: true, rows: result });

    } catch (e) {
      console.error('❌ ingresos-vs-gastos-por-responsable/detalle', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ============================================================
// EXPORT: Ingresos vs Gastos por responsable (MES o AÑO)
// PDF:   /club/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/pdf?anio=2026&mes=4
// EXCEL: /club/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/excel?anio=2026&mes=4
// Si NO viene mes => exporta TODO el año
// Columnas: Tipo ingreso/gasto | Tipo | Periodo | Monto | Descripción
// ============================================================

async function getMovsIngGastoPorRespExport(clubId, anio, mesOrNull) {
  const mes = mesOrNull ? Number(mesOrNull) : null;

  const q = `
    SELECT * FROM (
      SELECT
        COALESCE(ti.nombre, 'Otro ingreso') AS tipo_item,
        'ingreso'::text AS tipo,
        to_char(ig.fecha, 'YYYY-MM') AS periodo,
        ig.monto::numeric AS monto,
        COALESCE(ig.observacion, '') AS descripcion,
        COALESCE(CASE
            WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
            WHEN tr.id IS NULL THEN NULL
            WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
            ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
          END, '') AS socio
      FROM ingresos_generales ig
      LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
      LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
      LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
      LEFT JOIN socios ts ON ts.id = tr.socio_id
      LEFT JOIN socios gs ON gs.id = ig.socio_id
      WHERE ig.club_id = $1
        AND ig.activo = true
        AND EXTRACT(YEAR FROM ig.fecha) = $2
        AND ($3::int IS NULL OR EXTRACT(MONTH FROM ig.fecha) = $3::int)

      UNION ALL

      SELECT
        'Cuotas'::text AS tipo_item,
        'ingreso'::text AS tipo,
        to_char(pm.fecha_pago, 'YYYY-MM') AS periodo,
        pm.monto::numeric AS monto,
        ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
        COALESCE(NULLIF(BTRIM(
              COALESCE(COALESCE(pm.socio_apellido, s.apellido), '') || ' ' || COALESCE(COALESCE(pm.socio_nombre, s.nombre), '')
            ) || CASE WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN '' ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')' END, ''), '') AS socio
      FROM pagos_mensuales pm
      LEFT JOIN socios s ON s.id = pm.socio_id
      WHERE pm.club_id = $1
        AND pm.fecha_pago IS NOT NULL
        AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
        AND ($3::int IS NULL OR EXTRACT(MONTH FROM pm.fecha_pago) = $3::int)

      UNION ALL

      SELECT
        COALESCE(tg.nombre, 'Sin tipo') AS tipo_item,
        'gasto'::text AS tipo,
        to_char(g.periodo, 'YYYY-MM') AS periodo,
        g.monto::numeric AS monto,
        COALESCE(g.descripcion, '') AS descripcion,
        ''::text AS socio
      FROM gastos g
      LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
      WHERE g.club_id = $1
        AND g.activo = true
        AND EXTRACT(YEAR FROM g.periodo) = $2
        AND ($3::int IS NULL OR EXTRACT(MONTH FROM g.periodo) = $3::int)
    ) t
    ORDER BY periodo, tipo, tipo_item, descripcion;
  `;

  const r = await db.query(q, [clubId, anio, mes]);
  return r.rows || [];
}

// PDF export
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/pdf',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;
      const anio = Number(req.query.anio);
      const mes  = req.query.mes ? Number(req.query.mes) : null;

      if (!anio) return res.status(400).json({ ok:false, error:'anio es obligatorio' });
      if (mes !== null && (mes < 1 || mes > 12)) return res.status(400).json({ ok:false, error:'mes inválido (1-12)' });

      const rowsRaw = await getMovsIngGastoPorRespExport(clubId, anio, mes);
      const rows = rowsRaw.map(r => ({
        ...r,
        monto: Number(r.monto || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      }));

      return sendPDF(
        res,
        `Ingresos_vs_Gastos_por_responsable_${anio}${mes ? '-' + String(mes).padStart(2,'0') : ''}`,
        [
          { key:'tipo_item',   label:'Tipo ingreso/gasto', width: 120 },
          { key:'tipo',        label:'Tipo',              width: 45  },
          { key:'periodo',     label:'Periodo',           width: 60  },
          { key:'socio',       label:'Socio',             width: 110 },
          { key:'monto',       label:'Monto',             width: 65  },
          { key:'descripcion', label:'Descripción',       width: 145 }
        ],
        rows
      );
    } catch (e) {
      console.error('❌ export pdf ingresos-vs-gastos-por-responsable', e);
      return res.status(500).json({ ok:false, error: e.message });
    }
  }
);

// EXCEL export
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/excel',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;
      const anio = Number(req.query.anio);
      const mes  = req.query.mes ? Number(req.query.mes) : null;

      if (!anio) return res.status(400).json({ ok:false, error:'anio es obligatorio' });
      if (mes !== null && (mes < 1 || mes > 12)) return res.status(400).json({ ok:false, error:'mes inválido (1-12)' });

      const rows = await getMovsIngGastoPorRespExport(clubId, anio, mes);

      return sendExcel(
        res,
        `Ingresos_vs_Gastos_por_responsable_${anio}${mes ? '-' + String(mes).padStart(2,'0') : ''}`,
        [
          { key:'tipo_item',   label:'Tipo ingreso/gasto' },
          { key:'tipo',        label:'Tipo' },
          { key:'periodo',     label:'Periodo' },
          { key:'socio',       label:'Socio' },
          { key:'monto',       label:'Monto' },
          { key:'descripcion', label:'Descripción' }
        ],
        rows
      );
    } catch (e) {
      console.error('❌ export excel ingresos-vs-gastos-por-responsable', e);
      return res.status(500).json({ ok:false, error: e.message });
    }
  }
);

// ============================================================
// NUEVO: DETALLE POR MES PARA RANKING / CUENTAS / IG RESP
// ============================================================

// A) DETALLE: ingresos por tipo dentro del MES
// GET /club/:clubId/reportes/ingresos-por-tipo/detalle-mes?anio=2026&mes=4&tipo=Cuotas
router.get(
  '/:clubId/reportes/ingresos-por-tipo/detalle-mes',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);
    const tipo = (req.query.tipo || '').toString();
    // ✅ NUEVO: filtro opcional por Actividad / Categoría del socio,
    // igual que en el panel de Cuotas impagas. Solo aplica cuando
    // tipo === 'Cuotas' (los demás tipos de ingreso no tienen socio asociado).
    const actividad = (req.query.actividad || '').toString().trim() || null;
    const categoria = (req.query.categoria || '').toString().trim() || null;

    if (!anio || !mes || !tipo) {
      return res.status(400).json({ ok: false, error: 'anio, mes y tipo son obligatorios' });
    }

    try {
      // Si es Cuotas -> pagos_mensuales por fecha_pago (igual que tu ranking)
      if (tipo === 'Cuotas') {
  const q = `
    SELECT
      pm.id,
      pm.fecha_pago AS fecha,
      ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
      pm.cuenta,
      pm.monto,
      (s.apellido || ', ' || s.nombre)::text AS socio_nombre,
      s.actividad,
      s.categoria
    FROM pagos_mensuales pm
    JOIN socios s ON s.id = pm.socio_id
    WHERE pm.club_id = $1
      AND pm.fecha_pago IS NOT NULL
      AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
      AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
      AND ($4::text IS NULL OR s.actividad = $4)
      AND ($5::text IS NULL OR s.categoria = $5)
    ORDER BY pm.fecha_pago ASC
  `;
  const r = await db.query(q, [clubId, anio, mes, actividad, categoria]);
  return res.json({ ok: true, rows: r.rows });
}

      // Otros tipos -> ingresos_generales por fecha del mes
      const qOtros = `
        SELECT
          ig.id,
          ig.fecha,
          ig.monto,
          ig.observacion,
          ig.cuenta,
          COALESCE(ti.nombre, 'Otro ingreso') AS tipo,
          CASE
          WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
          WHEN tr.id IS NULL THEN NULL
          WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
          ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
        END AS socio_nombre
        FROM ingresos_generales ig
        LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
        LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
LEFT JOIN socios ts ON ts.id = tr.socio_id
LEFT JOIN socios gs ON gs.id = ig.socio_id
        WHERE ig.club_id = $1
          AND ig.activo = true
          AND EXTRACT(YEAR FROM ig.fecha) = $2
          AND EXTRACT(MONTH FROM ig.fecha) = $3
          AND COALESCE(ti.nombre, 'Otro ingreso') = $4
        ORDER BY ig.fecha DESC;
      `;
      const r2 = await db.query(qOtros, [clubId, anio, mes, tipo]);
      return res.json({ ok: true, rows: r2.rows });
    } catch (e) {
      console.error('❌ ingresos-por-tipo/detalle-mes', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// B) DETALLE: gastos por tipo dentro del MES
// GET /club/:clubId/reportes/gastos-por-tipo/detalle-mes?anio=2026&mes=4&tipo_gasto=Luz
router.get(
  '/:clubId/reportes/gastos-por-tipo/detalle-mes',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);
    const tipo_gasto = (req.query.tipo_gasto || '').toString();

    if (!anio || !mes || !tipo_gasto) {
      return res.status(400).json({ ok: false, error: 'anio, mes y tipo_gasto son obligatorios' });
    }

    try {
      const q = `
        SELECT
          g.id,
          g.periodo,
          g.fecha_gasto,
          g.monto,
          g.descripcion,
          COALESCE(tg.nombre, 'Sin tipo') AS tipo_gasto,
          COALESCE(rg.nombre, 'Sin responsable') AS responsable
        FROM gastos g
        LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
        LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
        WHERE g.club_id = $1
          AND g.activo = true
          AND EXTRACT(YEAR FROM g.periodo) = $2
          AND EXTRACT(MONTH FROM g.periodo) = $3
          AND COALESCE(tg.nombre, 'Sin tipo') = $4
        ORDER BY g.fecha_gasto;
      `;
      const r = await db.query(q, [clubId, anio, mes, tipo_gasto]);
      return res.json({ ok: true, rows: r.rows });
    } catch (e) {
      console.error('❌ gastos-por-tipo/detalle-mes', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// C) DETALLE: ingresos por responsable (en tu modelo "responsable" = cuenta)
// GET /club/:clubId/reportes/ingresos-por-responsable/detalle?anio=2026&mes=4&cuenta=Efectivo
router.get(
  '/:clubId/reportes/ingresos-por-responsable/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);
    const cuenta = (req.query.cuenta || '').toString();

    if (!anio || !mes || !cuenta) {
      return res.status(400).json({ ok: false, error: 'anio, mes y cuenta son obligatorios' });
    }

    try {
      // ingresos_generales del mes
      const q1 = `
        SELECT
          ig.id,
          ig.fecha,
          ig.monto,
          ig.observacion AS descripcion,
          COALESCE(ig.cuenta, 'Sin cuenta') AS cuenta,
          CASE
          WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
          WHEN tr.id IS NULL THEN NULL
          WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
          ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
        END AS socio_nombre,
          'Ingreso general'::text AS origen
        FROM ingresos_generales ig
        LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
LEFT JOIN socios ts ON ts.id = tr.socio_id
LEFT JOIN socios gs ON gs.id = ig.socio_id
        WHERE ig.club_id = $1
          AND ig.activo = true
          AND EXTRACT(YEAR FROM ig.fecha) = $2
          AND EXTRACT(MONTH FROM ig.fecha) = $3
          AND ${cuentaAgrupadaSQL('ig.cuenta')} = $4
        ORDER BY ig.fecha DESC;
      `;

      // cuotas pagadas en el mes (por fecha_pago)
      const q2 = `
  SELECT
    pm.id,
    pm.fecha_pago AS fecha,
    pm.monto,
    ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
    COALESCE(pm.cuenta, 'Sin cuenta') AS cuenta,

    -- ✅ socio_nombre “a prueba de borrado”
    (
      COALESCE(pm.socio_apellido, s.apellido, '') || ' ' ||
      COALESCE(pm.socio_nombre,  s.nombre,  '') ||
      CASE
        WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN ''
        ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')'
      END
    )::text AS socio_nombre,

    'Cuotas'::text AS origen
  FROM pagos_mensuales pm
  LEFT JOIN socios s ON s.id = pm.socio_id
  WHERE pm.club_id = $1
  AND pm.fecha_pago IS NOT NULL
  AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
  AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
  AND ${cuentaAgrupadaSQL('pm.cuenta')} = $4
  ORDER BY pm.fecha_pago DESC;
`;

      const [r1, r2] = await Promise.all([
        db.query(q1, [clubId, anio, mes, cuenta]),
        db.query(q2, [clubId, anio, mes, cuenta]),
      ]);

      const rows = r1.rows
        .map(x => ({ ...x, tipo: 'ING', socio: x.socio || null }))
        .concat(r2.rows.map(x => ({ ...x, tipo: 'CUOTA' })));

      return res.json({ ok: true, rows });
    } catch (e) {
      console.error('❌ ingresos-por-responsable/detalle', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// D) DETALLE: ingresos vs gastos por responsable (para clicks en el reporte #7)
// GET /club/:clubId/reportes/ingresos-vs-gastos-por-responsable/detalle?anio=2026&mes=4&responsable=Efectivo&tipo=ingresos|gastos|todos
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes  = Number(req.query.mes);
    const responsable = String(req.query.responsable || '');
    const tipo = String(req.query.tipo || 'todos').toLowerCase();

    if (!anio || !mes || !responsable) {
      return res.status(400).json({ ok: false, error: 'anio, mes y responsable son obligatorios' });
    }

    try {
      const result = {};

      // INGRESOS (responsable = cuenta)
      if (tipo === 'ingresos' || tipo === 'todos') {
        const qIngGen = `
          SELECT
            COALESCE(ti.nombre,'Otro ingreso') AS tipo_item,
            'ingreso'::text AS tipo,
            to_char(ig.fecha,'YYYY-MM') AS periodo,
            ig.monto::numeric AS monto,
            COALESCE(ig.observacion,'') AS descripcion,
            CASE
            WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
            WHEN tr.id IS NULL THEN NULL
            WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
            ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
          END AS socio
          FROM ingresos_generales ig
          LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
          LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
          LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
          LEFT JOIN socios ts ON ts.id = tr.socio_id
          LEFT JOIN socios gs ON gs.id = ig.socio_id
          WHERE ig.club_id = $1
            AND ig.activo = true
            AND EXTRACT(YEAR FROM ig.fecha) = $2
            AND EXTRACT(MONTH FROM ig.fecha) = $3
            AND ${cuentaAgrupadaSQL('ig.cuenta')} = $4
          ORDER BY ig.fecha DESC
        `;

        const qCuotas = `
          SELECT
            'Cuotas'::text AS tipo_item,
            'ingreso'::text AS tipo,
            to_char(pm.fecha_pago,'YYYY-MM') AS periodo,
            pm.monto::numeric AS monto,
            ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
            NULLIF(BTRIM(
              COALESCE(COALESCE(pm.socio_apellido, s.apellido), '') || ' ' || COALESCE(COALESCE(pm.socio_nombre, s.nombre), '')
            ) || CASE WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN '' ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')' END, '') AS socio
          FROM pagos_mensuales pm
          LEFT JOIN socios s ON s.id = pm.socio_id
          WHERE pm.club_id = $1
            AND pm.fecha_pago IS NOT NULL
            AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
            AND EXTRACT(MONTH FROM pm.fecha_pago) = $3
            AND ${cuentaAgrupadaSQL('pm.cuenta')} = $4
          ORDER BY pm.fecha_pago DESC
        `;

        const [rA, rB] = await Promise.all([
          db.query(qIngGen, [clubId, anio, mes, responsable]),
          db.query(qCuotas, [clubId, anio, mes, responsable])
        ]);

        result.ingresos = (rA.rows || []).concat(rB.rows || []);
      }

      // GASTOS (responsable = responsables_gasto.nombre)
      if (tipo === 'gastos' || tipo === 'todos') {
        const qGas = `
          SELECT
            COALESCE(tg.nombre,'Sin tipo') AS tipo_item,
            'gasto'::text AS tipo,
            to_char(g.periodo,'YYYY-MM') AS periodo,
            g.monto::numeric AS monto,
            COALESCE(g.descripcion,'') AS descripcion
          FROM gastos g
          LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
          LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
          WHERE g.club_id = $1
            AND g.activo = true
            AND EXTRACT(YEAR FROM g.periodo) = $2
            AND EXTRACT(MONTH FROM g.periodo) = $3
            AND COALESCE(rg.nombre,'Sin responsable') = $4
          ORDER BY g.fecha_gasto DESC
        `;

        const rG = await db.query(qGas, [clubId, anio, mes, responsable]);
        result.gastos = rG.rows || [];
      }

      return res.json({ ok: true, rows: result });

    } catch (e) {
      console.error('❌ ingresos-vs-gastos-por-responsable/detalle', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ============================================================
// EXPORT: Ingresos vs Gastos por responsable (MES o AÑO)
// PDF:   /club/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/pdf?anio=2026&mes=4
// EXCEL: /club/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/excel?anio=2026&mes=4
// Si NO viene mes => exporta TODO el año
// Columnas: Tipo ingreso/gasto | Tipo | Periodo | Monto | Descripción
// ============================================================

async function getMovsIngGastoPorRespExport(clubId, anio, mesOrNull) {
  const mes = mesOrNull ? Number(mesOrNull) : null;

  const q = `
    SELECT * FROM (
      SELECT
        COALESCE(ti.nombre, 'Otro ingreso') AS tipo_item,
        'ingreso'::text AS tipo,
        to_char(ig.fecha, 'YYYY-MM') AS periodo,
        ig.monto::numeric AS monto,
        COALESCE(ig.observacion, '') AS descripcion,
        COALESCE(CASE
            WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
            WHEN tr.id IS NULL THEN NULL
            WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
            ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
          END, '') AS socio
      FROM ingresos_generales ig
      LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
      LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
      LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
      LEFT JOIN socios ts ON ts.id = tr.socio_id
      LEFT JOIN socios gs ON gs.id = ig.socio_id
      WHERE ig.club_id = $1
        AND ig.activo = true
        AND EXTRACT(YEAR FROM ig.fecha) = $2
        AND ($3::int IS NULL OR EXTRACT(MONTH FROM ig.fecha) = $3::int)

      UNION ALL

      SELECT
        'Cuotas'::text AS tipo_item,
        'ingreso'::text AS tipo,
        to_char(pm.fecha_pago, 'YYYY-MM') AS periodo,
        pm.monto::numeric AS monto,
        ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
        COALESCE(NULLIF(BTRIM(
              COALESCE(COALESCE(pm.socio_apellido, s.apellido), '') || ' ' || COALESCE(COALESCE(pm.socio_nombre, s.nombre), '')
            ) || CASE WHEN COALESCE(pm.socio_numero, s.numero_socio) IS NULL THEN '' ELSE ' (#' || COALESCE(pm.socio_numero, s.numero_socio) || ')' END, ''), '') AS socio
      FROM pagos_mensuales pm
      LEFT JOIN socios s ON s.id = pm.socio_id
      WHERE pm.club_id = $1
        AND pm.fecha_pago IS NOT NULL
        AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
        AND ($3::int IS NULL OR EXTRACT(MONTH FROM pm.fecha_pago) = $3::int)

      UNION ALL

      SELECT
        COALESCE(tg.nombre, 'Sin tipo') AS tipo_item,
        'gasto'::text AS tipo,
        to_char(g.periodo, 'YYYY-MM') AS periodo,
        g.monto::numeric AS monto,
        COALESCE(g.descripcion, '') AS descripcion,
        ''::text AS socio
      FROM gastos g
      LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
      WHERE g.club_id = $1
        AND g.activo = true
        AND EXTRACT(YEAR FROM g.periodo) = $2
        AND ($3::int IS NULL OR EXTRACT(MONTH FROM g.periodo) = $3::int)
    ) t
    ORDER BY periodo, tipo, tipo_item, descripcion;
  `;

  const r = await db.query(q, [clubId, anio, mes]);
  return r.rows || [];
}

// PDF export
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/pdf',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;
      const anio = Number(req.query.anio);
      const mes  = req.query.mes ? Number(req.query.mes) : null;

      if (!anio) return res.status(400).json({ ok:false, error:'anio es obligatorio' });
      if (mes !== null && (mes < 1 || mes > 12)) {
        return res.status(400).json({ ok:false, error:'mes inválido (1-12)' });
      }

      const rowsRaw = await getMovsIngGastoPorRespExport(clubId, anio, mes);
      const rows = rowsRaw.map(r => ({
        ...r,
        monto: Number(r.monto || 0).toLocaleString('es-AR', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        })
      }));

      return sendPDF(
        res,
        `Ingresos_vs_Gastos_por_responsable_${anio}${mes ? '-' + String(mes).padStart(2,'0') : ''}`,
        [
          { key:'tipo_item',   label:'Tipo ingreso/gasto', width: 120 },
          { key:'tipo',        label:'Tipo',              width: 45  },
          { key:'periodo',     label:'Periodo',           width: 60  },
          { key:'socio',       label:'Socio',             width: 110 },
          { key:'monto',       label:'Monto',             width: 65  },
          { key:'descripcion', label:'Descripción',       width: 145 }
        ],
        rows
      );

    } catch (e) {
      console.error('❌ export pdf ingresos-vs-gastos-por-responsable', e);
      return res.status(500).json({ ok:false, error: e.message });
    }
  }
);

// EXCEL export
router.get(
  '/:clubId/reportes/ingresos-vs-gastos-por-responsable/export/excel',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    try {
      const { clubId } = req.params;
      const anio = Number(req.query.anio);
      const mes  = req.query.mes ? Number(req.query.mes) : null;

      if (!anio) return res.status(400).json({ ok:false, error:'anio es obligatorio' });
      if (mes !== null && (mes < 1 || mes > 12)) {
        return res.status(400).json({ ok:false, error:'mes inválido (1-12)' });
      }

      const rows = await getMovsIngGastoPorRespExport(clubId, anio, mes);

      return sendExcel(
        res,
        `Ingresos_vs_Gastos_por_responsable_${anio}${mes ? '-' + String(mes).padStart(2,'0') : ''}`,
        [
          { key:'tipo_item',   label:'Tipo ingreso/gasto' },
          { key:'tipo',        label:'Tipo' },
          { key:'periodo',     label:'Periodo' },
          { key:'socio',       label:'Socio' },
          { key:'monto',       label:'Monto' },
          { key:'descripcion', label:'Descripción' }
        ],
        rows
      );

    } catch (e) {
      console.error('❌ export excel ingresos-vs-gastos-por-responsable', e);
      return res.status(500).json({ ok:false, error: e.message });
    }
  }
);

// ============================================================
// NUEVO: Esperado mensual (DINÁMICO + FREEZE SOLO AL CERRAR MES)
// GET /club/:clubId/reportes/esperado-mensual?anio=2026&mes=5
// ============================================================
router.get(
  '/:clubId/reportes/esperado-mensual',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);

    if (Number.isNaN(anio) || Number.isNaN(mes) || mes < 1 || mes > 12) {
      return res.status(400).json({
        ok: false,
        error: 'anio y mes son obligatorios'
      });
    }

    try {
      const closedMonth = isClosedMonth(anio, mes);

      // 1) Si el mes ya cerró, intentar usar snapshot
      if (closedMonth) {
        const rExist = await db.query(
          `
          SELECT monto_esperado, socios_count
          FROM resumen_esperado_mensual
          WHERE club_id = $1
            AND anio = $2
            AND mes = $3
          LIMIT 1
          `,
          [clubId, anio, mes]
        );

        if (rExist.rowCount) {
          return res.json({
            ok: true,
            anio,
            mes,
            socios: Number(rExist.rows[0].socios_count),
            esperado: Number(rExist.rows[0].monto_esperado),
            source: 'guardado'
          });
        }
      }

      // 2) Calcular esperado en vivo
      const q = `
        SELECT
          -- ✅ FIX: becado histórico del mes $2/$3, no el valor actual de
          -- s.becado (ver migración 2026-09-30_socio_becado_historial).
          COALESCE(
            (
              SELECT h.becado
              FROM socio_becado_historial h
              WHERE h.socio_id = s.id
                AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
              ORDER BY h.vigente_desde DESC
              LIMIT 1
            ),
            s.becado
          ) AS becado,
          ec.monto AS excepcion_monto,
          a.precio_mensual,
          a.modalidad_pago
        FROM socios s
        LEFT JOIN excepciones_cuota ec
          ON ec.id = s.excepcion_cuota_id
          AND ec.club_id = s.club_id
          AND ec.activo = true
        LEFT JOIN actividades a
          ON a.nombre = s.actividad
          AND a.club_id = s.club_id
          AND a.activo = true
        WHERE s.club_id = $1
          AND s.activo = true
          AND (
            s.fecha_ingreso IS NULL
            OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
            OR (
              EXTRACT(YEAR FROM s.fecha_ingreso) = $2
              AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
            )
          )
      `;

      const r = await db.query(q, [clubId, anio, mes]);

      let totalEsperado = 0;
      let sociosCount = 0;

      for (const s of r.rows) {
        if (s.becado) continue;
        if (s.modalidad_pago === 'por_clases') continue;

        const monto =
          s.excepcion_monto !== null && s.excepcion_monto !== undefined
            ? Number(s.excepcion_monto) || 0
            : Number(s.precio_mensual) || 0;

        totalEsperado += monto;
        sociosCount++;
      }

      // 2.b) Paquetes de clases que arrancan este mes/año (por su fecha de
      // inicio): el monto total del paquete se suma como esperado de ese
      // mes puntual.
      const rPlanClases = await db.query(
        `
        SELECT p.monto_total
        FROM planes_clases_socio p
        JOIN socios s ON s.id = p.socio_id
        WHERE p.club_id = $1
          AND p.activo = true
          AND s.activo = true
          AND p.fecha_inicio IS NOT NULL
          AND EXTRACT(YEAR FROM p.fecha_inicio) = $2
          AND EXTRACT(MONTH FROM p.fecha_inicio) = $3
        `,
        [clubId, anio, mes]
      );
      for (const pc of rPlanClases.rows) {
        totalEsperado += Number(pc.monto_total) || 0;
      }

      // 3) Guardar SOLO si el mes ya cerró
      if (closedMonth) {
        await db.query(
          `
          INSERT INTO resumen_esperado_mensual
            (club_id, anio, mes, monto_esperado, socios_count)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (club_id, anio, mes) DO NOTHING
          `,
          [clubId, anio, mes, totalEsperado, sociosCount]
        );
      }

      // 4) Respuesta
      return res.json({
        ok: true,
        anio,
        mes,
        socios: sociosCount,
        esperado: totalEsperado,
        source: closedMonth ? 'calculado_y_guardado' : 'dinamico'
      });

    } catch (e) {
      console.error('❌ esperado-mensual:', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ============================================================
// NUEVO: Recaudado mensual
// GET /club/:clubId/reportes/recaudado-mensual?anio=2026&mes=5
// ============================================================
router.get(
  '/:clubId/reportes/recaudado-mensual',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({
        ok: false,
        error: 'anio y mes son obligatorios'
      });
    }

    try {
      const q = `
        SELECT COALESCE(SUM(monto), 0) AS total
        FROM pagos_mensuales
        WHERE club_id = $1
          AND anio = $2
          AND mes = $3
      `;

      const r = await db.query(q, [clubId, anio, mes]);

      return res.json({
        ok: true,
        anio,
        mes,
        recaudado: Number(r.rows[0].total || 0)
      });

    } catch (e) {
      console.error('❌ recaudado-mensual:', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// ============================================================
// NUEVO: Reporte Esperado vs Recaudado
// GET /club/:clubId/reportes/esperado-vs-recaudado?anio=2026&mes=5
// ============================================================
router.get(
  '/:clubId/reportes/esperado-vs-recaudado',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({
        ok: false,
        error: 'anio y mes son obligatorios'
      });
    }

    try {
      const closedMonth = isClosedMonth(anio, mes);

      let esperado = 0;
      let socios = 0;
      let necesitaRecalcular = true;
      let snapshotSource = 'dinamico';

      // 1) Si el mes cerró, intentar usar snapshot — pero solo si sigue vigente
      if (closedMonth) {
        const rExist = await db.query(
          `
          SELECT monto_esperado, socios_count, created_at
          FROM resumen_esperado_mensual
          WHERE club_id = $1
            AND anio = $2
            AND mes = $3
          LIMIT 1
          `,
          [clubId, anio, mes]
        );

        if (rExist.rowCount) {
          const rCambios = await db.query(
            `
            SELECT EXISTS (
              SELECT 1 FROM socios
              WHERE club_id = $1
                AND updated_at > $2
            ) AS hay_cambios
            `,
            [clubId, rExist.rows[0].created_at]
          );

          const snapshotDesactualizado = rCambios.rows[0].hay_cambios;

          if (!snapshotDesactualizado) {
            esperado = Number(rExist.rows[0].monto_esperado);
            socios = Number(rExist.rows[0].socios_count);
            necesitaRecalcular = false;
            snapshotSource = 'guardado';
          } else {
            snapshotSource = 'recalculado_por_cambios';
          }
        }
      }

      // 2) Si no había snapshot vigente, o quedó desactualizado, o el mes no cerró: calcular en vivo
      if (necesitaRecalcular) {
const q = `
  SELECT
    -- ✅ FIX: becado histórico del mes $2/$3, no el valor actual de
    -- s.becado (ver migración 2026-09-30_socio_becado_historial).
    COALESCE(
      (
        SELECT h.becado
        FROM socio_becado_historial h
        WHERE h.socio_id = s.id
          AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
        ORDER BY h.vigente_desde DESC
        LIMIT 1
      ),
      s.becado
    ) AS becado,
    EXISTS (
      SELECT 1
      FROM grupos_familiares gf
      WHERE gf.club_id = s.club_id
        AND gf.jefe_socio_id = s.id
        AND gf.activo = true
    ) AS es_jefe_plan_familiar,
    EXISTS (
      SELECT 1
      FROM grupos_familiares gf
      JOIN grupos_familiares_miembros gfm
        ON gfm.grupo_familiar_id = gf.id
      WHERE gf.club_id = s.club_id
        AND gfm.socio_id = s.id
        AND gf.activo = true
    ) AS es_miembro_plan_familiar,
    ec.monto AS excepcion_monto,
    a.precio_mensual AS actividad_monto,
    a.modalidad_pago AS actividad_modalidad_pago,
    agf.precio_mensual AS grupo_familiar_monto,
    COALESCE(adic.adicionales_monto, 0) AS adicionales_monto
  FROM socios s
  LEFT JOIN excepciones_cuota ec
    ON ec.id = s.excepcion_cuota_id
    AND ec.club_id = s.club_id
    AND ec.activo = true
  LEFT JOIN actividades a
    ON a.nombre = s.actividad
    AND a.club_id = s.club_id
    AND a.activo = true
  LEFT JOIN actividades agf
    ON agf.nombre = 'Grupo Familiar'
    AND agf.club_id = s.club_id
    AND agf.activo = true
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(aa.precio_mensual), 0) AS adicionales_monto
    FROM jsonb_array_elements_text(
      COALESCE(NULLIF(s.actividades_adicionales, ''), '[]')::jsonb
    ) ad(nombre)
    LEFT JOIN actividades_adicionales aa
      ON aa.club_id = s.club_id
     AND aa.activo = true
     AND TRIM(aa.nombre) = TRIM(ad.nombre)
  ) adic ON true
  WHERE s.club_id = $1
    AND s.activo = true
    AND (
      s.fecha_ingreso IS NULL
      OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
      OR (
        EXTRACT(YEAR FROM s.fecha_ingreso) = $2
        AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
      )
    )
`;

        const r = await db.query(q, [clubId, anio, mes]);

        esperado = 0;
        socios = 0;

for (const s of r.rows) {
  if (s.becado) continue;
  if (s.actividad_modalidad_pago === 'por_clases') continue;

  if (s.es_miembro_plan_familiar) continue;

  let montoBase = 0;

  if (s.excepcion_monto !== null && s.excepcion_monto !== undefined) {
    montoBase = Number(s.excepcion_monto) || 0;
  } else if (s.es_jefe_plan_familiar) {
    montoBase = Number(s.grupo_familiar_monto) || 0;
  } else {
    montoBase = Number(s.actividad_monto) || 0;
  }

  const montoAdicionales = Number(s.adicionales_monto || 0);

  esperado += montoBase + montoAdicionales;
  socios++;
}

// ✅ Sumar lo esperado de los planes de cuotas personalizados (ej: equitación)
// cuya cuota vence este mes/año, tengan o no ya el pago registrado.
const rPlanEsperado = await db.query(
  `
  SELECT COALESCE(SUM(c.monto), 0) AS total
  FROM planes_actividad_cuotas c
  JOIN planes_actividad_socio p ON p.id = c.plan_id
  JOIN socios s ON s.id = p.socio_id
  WHERE p.club_id = $1
    AND p.activo = true
    AND s.activo = true
    AND c.anio = $2
    AND c.mes = $3
  `,
  [clubId, anio, mes]
);
esperado += Number(rPlanEsperado.rows[0]?.total || 0);

// ✅ Sumar lo esperado de los paquetes de clases (ej: clases sueltas) cuya
// fecha de inicio cae en este mes/año: se cuenta el monto total del
// paquete como esperado de ese mes puntual (no se repite los meses
// siguientes).
const rPlanClasesEsperado = await db.query(
  `
  SELECT COALESCE(SUM(p.monto_total), 0) AS total
  FROM planes_clases_socio p
  JOIN socios s ON s.id = p.socio_id
  WHERE p.club_id = $1
    AND p.activo = true
    AND s.activo = true
    AND p.fecha_inicio IS NOT NULL
    AND EXTRACT(YEAR FROM p.fecha_inicio) = $2
    AND EXTRACT(MONTH FROM p.fecha_inicio) = $3
  `,
  [clubId, anio, mes]
);
esperado += Number(rPlanClasesEsperado.rows[0]?.total || 0);

        // Guardar/actualizar snapshot SOLO si el mes cerró
        if (closedMonth) {
          await db.query(
            `
            INSERT INTO resumen_esperado_mensual
              (club_id, anio, mes, monto_esperado, socios_count, created_at)
            VALUES ($1, $2, $3, $4, $5, NOW())
            ON CONFLICT (club_id, anio, mes) DO UPDATE
              SET monto_esperado = EXCLUDED.monto_esperado,
                  socios_count   = EXCLUDED.socios_count,
                  created_at     = NOW()
            `,
            [clubId, anio, mes, esperado, socios]
          );
        }
      }

      // 3) Recaudado
      const rPagos = await db.query(
        `
        SELECT COALESCE(SUM(monto), 0) AS total
        FROM pagos_mensuales
        WHERE club_id = $1
          AND anio = $2
          AND mes = $3
        `,
        [clubId, anio, mes]
      );

      const recaudado = Number(rPagos.rows[0].total || 0);
      const diferencia = recaudado - esperado;

      return res.json({
        ok: true,
        anio,
        mes,
        socios,
        esperado,
        recaudado,
        diferencia,
        source: closedMonth ? snapshotSource : 'dinamico'
      });

    } catch (e) {
      console.error('❌ esperado-vs-recaudado:', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);

router.get(
  '/:clubId/reportes/esperado-vs-recaudado/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {

    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({ ok: false, error: 'anio y mes son obligatorios' });
    }

try {

const qEsperado = `
WITH becado_hist AS (
  -- ✅ FIX: becado histórico del mes $2/$3 para cada socio del club, en vez
  -- del valor actual de socios.becado (ver migración
  -- 2026-09-30_socio_becado_historial). Se calcula una sola vez acá y se
  -- usa con LEFT JOIN en base_conceptos y adicionales_conceptos.
  SELECT
    s.id AS socio_id,
    COALESCE(
      (
        SELECT h.becado
        FROM socio_becado_historial h
        WHERE h.socio_id = s.id
          AND h.vigente_desde <= (make_date($2::int, $3::int, 1) + INTERVAL '1 month - 1 day')::date
        ORDER BY h.vigente_desde DESC
        LIMIT 1
      ),
      s.becado
    ) AS becado
  FROM socios s
  WHERE s.club_id = $1
),
base_conceptos AS (
  SELECT
    CASE
      WHEN bh.becado THEN NULL
      WHEN COALESCE(a.modalidad_pago, 'mensual') = 'por_clases' THEN NULL
      WHEN EXISTS (
        SELECT 1
        FROM grupos_familiares gf
        JOIN grupos_familiares_miembros gfm
          ON gfm.grupo_familiar_id = gf.id
        WHERE gfm.socio_id = s.id
          AND gf.activo = true
      ) THEN NULL
      WHEN ec.monto IS NOT NULL THEN 'Excepción: ' || COALESCE(ec.nombre, 'Excepción')
      WHEN EXISTS (
        SELECT 1
        FROM grupos_familiares gf
        WHERE gf.jefe_socio_id = s.id
          AND gf.activo = true
      ) THEN 'Grupo Familiar'
      ELSE COALESCE(TRIM(s.actividad), 'Sin actividad')
    END AS actividad,
    CASE
      WHEN bh.becado THEN 0
      WHEN COALESCE(a.modalidad_pago, 'mensual') = 'por_clases' THEN 0
      WHEN EXISTS (
        SELECT 1
        FROM grupos_familiares gf
        JOIN grupos_familiares_miembros gfm
          ON gfm.grupo_familiar_id = gf.id
        WHERE gfm.socio_id = s.id
          AND gf.activo = true
      ) THEN 0
      WHEN ec.monto IS NOT NULL THEN COALESCE(ec.monto, 0)
      WHEN EXISTS (
        SELECT 1
        FROM grupos_familiares gf
        WHERE gf.jefe_socio_id = s.id
          AND gf.activo = true
      ) THEN COALESCE(agf.precio_mensual, 0)
      ELSE COALESCE(a.precio_mensual, 0)
    END AS esperado
  FROM socios s
  JOIN becado_hist bh ON bh.socio_id = s.id
  LEFT JOIN excepciones_cuota ec
    ON ec.id = s.excepcion_cuota_id
   AND ec.club_id = s.club_id
   AND ec.activo = true
  LEFT JOIN actividades a
    ON a.nombre = s.actividad
   AND a.club_id = s.club_id
   AND a.activo = true
  LEFT JOIN actividades agf
    ON agf.nombre = 'Grupo Familiar'
   AND agf.club_id = s.club_id
   AND agf.activo = true
  WHERE s.club_id = $1
    AND s.activo = true
    AND (
      s.fecha_ingreso IS NULL
      OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
      OR (
        EXTRACT(YEAR FROM s.fecha_ingreso) = $2
        AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
      )
    )
),
adicionales_conceptos AS (
  SELECT
    'Adicional: ' || TRIM(ad.nombre) AS actividad,
    COALESCE(aa.precio_mensual, 0) AS esperado
  FROM socios s
  JOIN becado_hist bh ON bh.socio_id = s.id
  CROSS JOIN LATERAL jsonb_array_elements_text(
    COALESCE(NULLIF(s.actividades_adicionales, ''), '[]')::jsonb
  ) ad(nombre)
  LEFT JOIN actividades_adicionales aa
    ON aa.club_id = s.club_id
   AND aa.activo = true
   AND TRIM(aa.nombre) = TRIM(ad.nombre)
  WHERE s.club_id = $1
    AND s.activo = true
    AND bh.becado = false
    AND NOT EXISTS (
      SELECT 1
      FROM grupos_familiares gf
      JOIN grupos_familiares_miembros gfm
        ON gfm.grupo_familiar_id = gf.id
      WHERE gfm.socio_id = s.id
        AND gf.activo = true
    )
    AND (
      s.fecha_ingreso IS NULL
      OR EXTRACT(YEAR FROM s.fecha_ingreso) < $2
      OR (
        EXTRACT(YEAR FROM s.fecha_ingreso) = $2
        AND EXTRACT(MONTH FROM s.fecha_ingreso) <= $3
      )
    )
),
plan_conceptos AS (
  -- ✅ Cuotas de planes de cuotas personalizados (ej: equitación) que
  -- vencen este mes/año. Mismo formato de nombre que usa el pago
  -- ("Actividad - Cuota N/Total") para que se agrupen en una sola fila
  -- junto con lo recaudado.
  SELECT
    COALESCE(aa.nombre, ad.nombre) || ' - Cuota ' || c.numero_cuota || '/' || COUNT(*) OVER (PARTITION BY c.plan_id) AS actividad,
    c.monto AS esperado
  FROM planes_actividad_cuotas c
  JOIN planes_actividad_socio p ON p.id = c.plan_id
  -- ✅ FIX: el plan puede ser de actividad adicional o deportiva
  LEFT JOIN actividades_adicionales aa
    ON aa.id = p.actividad_id AND p.tipo_actividad = 'adicional'
  LEFT JOIN actividades ad
    ON ad.id = p.actividad_id AND p.tipo_actividad = 'deportiva'
  JOIN socios s ON s.id = p.socio_id
  WHERE p.club_id = $1
    AND p.activo = true
    AND s.activo = true
    AND c.anio = $2
    AND c.mes = $3
),
plan_clases_conceptos AS (
  -- ✅ Paquetes de clases (ej: clases sueltas) que arrancan este mes/año
  -- (según su fecha de inicio): se cuenta el monto total del paquete como
  -- esperado de ese mes puntual (no se repite los meses siguientes).
  SELECT
    COALESCE(aa.nombre, ad.nombre) || ' - Paquete de clases' AS actividad,
    p.monto_total AS esperado
  FROM planes_clases_socio p
  LEFT JOIN actividades_adicionales aa
    ON aa.id = p.actividad_id AND p.tipo_actividad = 'adicional'
  LEFT JOIN actividades ad
    ON ad.id = p.actividad_id AND p.tipo_actividad = 'deportiva'
  JOIN socios s ON s.id = p.socio_id
  WHERE p.club_id = $1
    AND p.activo = true
    AND s.activo = true
    AND p.fecha_inicio IS NOT NULL
    AND EXTRACT(YEAR FROM p.fecha_inicio) = $2
    AND EXTRACT(MONTH FROM p.fecha_inicio) = $3
)
SELECT
  actividad,
  SUM(esperado) AS esperado
FROM (
  SELECT actividad, esperado FROM base_conceptos
  UNION ALL
  SELECT actividad, esperado FROM adicionales_conceptos
  UNION ALL
  SELECT actividad, esperado FROM plan_conceptos
  UNION ALL
  SELECT actividad, esperado FROM plan_clases_conceptos
) t
WHERE actividad IS NOT NULL
GROUP BY actividad
`;

const qRecaudado = `
WITH rec_detalle AS (
  SELECT
    CASE
      WHEN COALESCE(d.elem->>'tipo', '') = 'adicional'
        THEN 'Adicional: ' || COALESCE(TRIM(d.elem->>'nombre'), 'Sin nombre')
      ELSE COALESCE(TRIM(d.elem->>'nombre'), 'Sin actividad')
    END AS actividad,
    CASE
      WHEN COALESCE((d.elem->>'seleccionado')::boolean, false)
        THEN COALESCE((d.elem->>'monto')::numeric, 0)
      ELSE 0
    END AS monto
  FROM pagos_mensuales pm
  CROSS JOIN LATERAL jsonb_array_elements(
    COALESCE(NULLIF(pm.detalle_pago::text, ''), '[]')::jsonb
  ) d(elem)
  WHERE pm.club_id = $1
    AND pm.anio = $2
    AND pm.mes = $3
    AND pm.detalle_pago IS NOT NULL
    AND pm.detalle_pago::text <> ''
    AND pm.detalle_pago::text <> 'null'
    AND pm.detalle_pago::text <> '[]'
),
rec_fallback_base AS (
  SELECT
    pm.monto,
    CASE
      WHEN gf_jefe.socio_id IS NOT NULL THEN 'Grupo Familiar'
      WHEN ec.nombre IS NOT NULL THEN 'Excepción: ' || ec.nombre
      ELSE COALESCE(TRIM(s.actividad), 'Sin actividad')
    END AS actividad
  FROM pagos_mensuales pm
  JOIN socios s
    ON s.id = pm.socio_id
  LEFT JOIN excepciones_cuota ec
    ON ec.id = s.excepcion_cuota_id
   AND ec.club_id = s.club_id
   AND ec.activo = true
  LEFT JOIN (
    SELECT
      gf.club_id,
      gf.jefe_socio_id AS socio_id
    FROM grupos_familiares gf
    WHERE gf.activo = true
    GROUP BY gf.club_id, gf.jefe_socio_id
  ) gf_jefe
    ON gf_jefe.club_id = s.club_id
   AND gf_jefe.socio_id = s.id
  WHERE pm.club_id = $1
    AND pm.anio = $2
    AND pm.mes = $3
    AND (
      pm.detalle_pago IS NULL
      OR pm.detalle_pago::text = ''
      OR pm.detalle_pago::text = 'null'
      OR pm.detalle_pago::text = '[]'
    )
),
rec_fallback AS (
  SELECT
    actividad,
    SUM(monto) AS monto
  FROM rec_fallback_base
  GROUP BY actividad
)
SELECT
  actividad,
  SUM(monto) AS recaudado
FROM (
  SELECT actividad, monto FROM rec_detalle
  UNION ALL
  SELECT actividad, monto FROM rec_fallback
) t
GROUP BY actividad
`;

const [rEsp, rRec] = await Promise.all([
  db.query(qEsperado, [clubId, anio, mes]),
  db.query(qRecaudado, [clubId, anio, mes])
]);

const map = new Map();

rEsp.rows.forEach(r => {
  map.set(r.actividad, {
    actividad: r.actividad,
    esperado: Number(r.esperado || 0),
    recaudado: 0
  });
});

rRec.rows.forEach(r => {
  const a = r.actividad || 'Sin actividad';
  if (!map.has(a)) {
    map.set(a, { actividad: a, esperado: 0, recaudado: 0 });
  }
  map.get(a).recaudado = Number(r.recaudado || 0);
});

const rows = Array.from(map.values())
  .sort((a, b) => b.esperado - a.esperado);

return res.json({
  ok: true,
  rows
});

    } catch (e) {
      console.error('❌ EVR detalle', e);
      res.status(500).json({ ok:false, error:e.message });
    }
  }
);

// ============================================================
// NUEVO: Ingresos y gastos por día (por mes)
// GET /club/:clubId/reportes/ingresos-gastos-por-dia?anio=2026&mes=5
// ============================================================
router.get(
  '/:clubId/reportes/ingresos-gastos-por-dia',
  requireAuth,
  requireClubAccess,
  async (req, res) => {

    const { clubId } = req.params;
    const anio = Number(req.query.anio);
    const mes = Number(req.query.mes);

    if (!anio || !mes) {
      return res.status(400).json({
        ok: false,
        error: 'anio y mes son obligatorios'
      });
    }

    try {

      const q = `
        WITH dias AS (
          SELECT
            generate_series(
              make_date($2, $3, 1),
              (make_date($2, $3, 1) + interval '1 month - 1 day')::date,
              interval '1 day'
            )::date AS fecha
        ),

        ingresos AS (
          SELECT
            fecha::date,
            SUM(monto) AS total
          FROM (
            -- Cuotas
            SELECT
              pm.fecha_pago::date AS fecha,
              pm.monto
            FROM pagos_mensuales pm
            WHERE pm.club_id = $1
              AND pm.fecha_pago IS NOT NULL
              AND EXTRACT(YEAR FROM pm.fecha_pago) = $2
              AND EXTRACT(MONTH FROM pm.fecha_pago) = $3

            UNION ALL

            -- Ingresos generales
            SELECT
              ig.fecha::date AS fecha,
              ig.monto
            FROM ingresos_generales ig
            WHERE ig.club_id = $1
              AND ig.activo = true
              AND EXTRACT(YEAR FROM ig.fecha) = $2
              AND EXTRACT(MONTH FROM ig.fecha) = $3
          ) t
          GROUP BY fecha
        ),

        gastos AS (
          SELECT
            g.fecha_gasto::date AS fecha,
            SUM(g.monto) AS total
          FROM gastos g
          WHERE g.club_id = $1
            AND g.activo = true
            AND EXTRACT(YEAR FROM g.fecha_gasto) = $2
            AND EXTRACT(MONTH FROM g.fecha_gasto) = $3
          GROUP BY g.fecha_gasto::date
        )

        SELECT
          d.fecha,
          EXTRACT(DAY FROM d.fecha)::int AS dia,

          COALESCE(i.total, 0) AS ingresos,
          COALESCE(g.total, 0) AS gastos,
          COALESCE(i.total, 0) - COALESCE(g.total, 0) AS resultado

        FROM dias d
        LEFT JOIN ingresos i ON i.fecha = d.fecha
        LEFT JOIN gastos g ON g.fecha = d.fecha
        ORDER BY d.fecha
      `;

      const r = await db.query(q, [clubId, anio, mes]);

      return res.json({
        ok: true,
        anio,
        mes,
        rows: r.rows.map(row => ({
          fecha: row.fecha,
          dia: Number(row.dia),
          ingresos: Number(row.ingresos || 0),
          gastos: Number(row.gastos || 0),
          resultado: Number(row.resultado || 0)
        }))
      });

    } catch (e) {
      console.error('❌ ingresos-gastos-por-dia:', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

router.get(
  '/:clubId/reportes/ingresos-gastos-por-dia/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {

    const { clubId } = req.params;
    const { fecha, tipo } = req.query;

    if (!fecha || !tipo) {
      return res.status(400).json({ ok: false, error: 'fecha y tipo requeridos' });
    }

    try {

      if (tipo === 'ingresos') {

        const r = await db.query(`
          SELECT *
          FROM (
            SELECT
              pm.fecha_pago::date AS fecha,
              'Cuota' AS origen,
              pm.monto,
              pm.cuenta,
              s.apellido || ' ' || s.nombre AS socio_nombre,
              ('Cuota ' || pm.mes || '/' || pm.anio) AS descripcion
            FROM pagos_mensuales pm
            LEFT JOIN socios s ON s.id = pm.socio_id
            WHERE pm.club_id = $1
              AND pm.fecha_pago::date = $2

            UNION ALL

            SELECT
              ig.fecha::date AS fecha,
              'Ingreso' AS origen,
              ig.monto,
              ig.cuenta,
              CASE
          WHEN gs.id IS NOT NULL THEN (gs.apellido || ' ' || gs.nombre || CASE WHEN gs.numero_socio IS NULL THEN '' ELSE ' (#' || gs.numero_socio || ')' END)
          WHEN tr.id IS NULL THEN NULL
          WHEN ts.id IS NOT NULL THEN (ts.apellido || ' ' || ts.nombre || CASE WHEN ts.numero_socio IS NULL THEN '' ELSE ' (#' || ts.numero_socio || ')' END)
          ELSE COALESCE(NULLIF(BTRIM(tr.nombre_referencia), ''), 'No socio')
        END AS socio_nombre,
              ig.observacion AS descripcion
            FROM ingresos_generales ig
            LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
LEFT JOIN socios ts ON ts.id = tr.socio_id
LEFT JOIN socios gs ON gs.id = ig.socio_id
            WHERE ig.club_id = $1
              AND ig.activo = true
              AND ig.fecha::date = $2
          ) t
        `, [clubId, fecha]);

        return res.json({ ok: true, rows: r.rows });
      }

      if (tipo === 'gastos') {

        const r = await db.query(`
          SELECT
            g.fecha_gasto::date AS fecha,
            g.monto,
            g.descripcion,
            tg.nombre AS tipo_gasto,
            rg.nombre AS responsable
          FROM gastos g
          LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
          LEFT JOIN responsables_gasto rg ON rg.id = g.responsable_id
          WHERE g.club_id = $1
            AND g.fecha_gasto::date = $2
        `, [clubId, fecha]);

        return res.json({ ok: true, rows: r.rows });
      }

      return res.status(400).json({ ok: false, error: 'tipo inválido' });

    } catch (e) {
      console.error('❌ detalle dia:', e);
      res.status(500).json({ ok: false, error: e.message });
    }
  }
);


// ============================================================
// REPORTE: INGRESOS POR SOCIO
// ✅ NUEVO. Muestra los ingresos asociados a un socio:
//   - resumen: socios con "otros ingresos" asignados (ingresos_generales
//     con socio_id, más las compras de la tienda) en el año.
//   - detalle: todo lo que pagó un socio (cuotas + otros ingresos + tienda).
// ============================================================
const UUID_RE_ING_SOCIO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function anioIngSocio(raw) {
  // 'todos' => sin filtro de año (null)
  if (String(raw || '').toLowerCase() === 'todos') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 2000 && n < 2200 ? n : new Date().getFullYear();
}

// GET /club/:clubId/reportes/ingresos-por-socio/resumen?anio=2026|todos
router.get(
  '/:clubId/reportes/ingresos-por-socio/resumen',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = anioIngSocio(req.query.anio);

    try {
      const r = await db.query(
        `
        SELECT
          s.id AS socio_id,
          (s.apellido || ' ' || s.nombre)::text AS socio_nombre,
          s.numero_socio,
          COUNT(*)::int AS cantidad,
          SUM(ig.monto)::numeric AS total
        FROM ingresos_generales ig
        LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
        LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
        JOIN socios s ON s.id = COALESCE(ig.socio_id, tr.socio_id)
        WHERE ig.club_id = $1
          AND ig.activo = true
          AND ($2::int IS NULL OR EXTRACT(YEAR FROM ig.fecha) = $2::int)
        GROUP BY s.id, s.apellido, s.nombre, s.numero_socio
        ORDER BY total DESC, socio_nombre ASC
        `,
        [clubId, anio]
      );
      return res.json({ ok: true, rows: r.rows });
    } catch (e) {
      console.error('❌ ingresos-por-socio/resumen', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// GET /club/:clubId/reportes/ingresos-por-socio/detalle?socio_id=<uuid>&anio=2026|todos
router.get(
  '/:clubId/reportes/ingresos-por-socio/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const socioId = String(req.query.socio_id || '');
    const anio = anioIngSocio(req.query.anio);

    if (!UUID_RE_ING_SOCIO.test(socioId)) {
      return res.status(400).json({ ok: false, error: 'socio_id inválido' });
    }

    try {
      const rSocio = await db.query(
        `SELECT id, numero_socio, nombre, apellido FROM socios WHERE id = $1 AND club_id = $2`,
        [socioId, clubId]
      );
      if (!rSocio.rowCount) {
        return res.status(404).json({ ok: false, error: 'Socio no encontrado' });
      }

      const r = await db.query(
        `
        SELECT *
        FROM (
          SELECT
            pm.fecha_pago::date AS fecha,
            'Cuota'::text AS origen,
            ('Cuota ' || pm.mes || '/' || pm.anio)::text AS descripcion,
            COALESCE(pm.cuenta, '')::text AS cuenta,
            pm.monto::numeric AS monto
          FROM pagos_mensuales pm
          WHERE pm.club_id = $1
            AND pm.socio_id = $2
            AND pm.fecha_pago IS NOT NULL
            AND ($3::int IS NULL OR EXTRACT(YEAR FROM pm.fecha_pago) = $3::int)

          UNION ALL

          SELECT
            ig.fecha::date AS fecha,
            COALESCE(ti.nombre, 'Otro ingreso')::text AS origen,
            COALESCE(ig.observacion, '')::text AS descripcion,
            COALESCE(ig.cuenta, '')::text AS cuenta,
            ig.monto::numeric AS monto
          FROM ingresos_generales ig
          LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
          LEFT JOIN tienda_reserva_ingresos tri ON tri.ingreso_id = ig.id
          LEFT JOIN tienda_reservas tr ON tr.id = tri.reserva_id
          WHERE ig.club_id = $1
            AND ig.activo = true
            AND COALESCE(ig.socio_id, tr.socio_id) = $2
            AND ($3::int IS NULL OR EXTRACT(YEAR FROM ig.fecha) = $3::int)
        ) t
        ORDER BY fecha DESC
        `,
        [clubId, socioId, anio]
      );

      // Totales por origen (Cuota, Tienda, Cantina, ...)
      const porOrigen = {};
      let total = 0;
      for (const row of r.rows) {
        const m = Number(row.monto || 0);
        total += m;
        porOrigen[row.origen] = (porOrigen[row.origen] || 0) + m;
      }
      const totales = Object.keys(porOrigen)
        .map(o => ({ origen: o, total: porOrigen[o] }))
        .sort((a, b) => b.total - a.total);

      return res.json({
        ok: true,
        socio: rSocio.rows[0],
        rows: r.rows,
        totales,
        total,
      });
    } catch (e) {
      console.error('❌ ingresos-por-socio/detalle', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);


// ============================================================
// REPORTE: RESULTADO POR ACTIVIDAD Y CATEGORÍA
// ✅ NUEVO. Ingresos vs gastos agrupados por Actividad > Categoría.
//   - Ingresos: cuotas cobradas (según la actividad y categoría ACTUALES del
//     socio, columnas de texto socios.actividad / socios.categoria) + otros
//     ingresos (ingresos_generales) que tengan actividad/categoría asignadas.
//   - Gastos: gastos que tengan actividad/categoría asignadas.
//   Lo que no tiene actividad o categoría se agrupa en "Sin actividad" /
//   "Sin categoría".
// ============================================================
function movimientosActividadSQL() {
  return `
    SELECT
      pm.fecha_pago::date AS fecha,
      'Ingreso'::text AS tipo,
      'Cuota'::text AS origen,
      ('Cuota ' || pm.mes || '/' || pm.anio || ' - ' || COALESCE(NULLIF(BTRIM(s.apellido || ' ' || s.nombre), ''), 'Socio'))::text AS descripcion,
      COALESCE(NULLIF(BTRIM(s.actividad), ''), 'Sin actividad')::text AS actividad,
      COALESCE(NULLIF(BTRIM(s.categoria), ''), 'Sin categoría')::text AS categoria,
      pm.monto::numeric AS monto
    FROM pagos_mensuales pm
    JOIN socios s ON s.id = pm.socio_id
    WHERE pm.club_id = $1
      AND pm.fecha_pago IS NOT NULL
      AND ($2::int IS NULL OR EXTRACT(YEAR FROM pm.fecha_pago) = $2::int)

    UNION ALL

    SELECT
      ig.fecha::date,
      'Ingreso'::text,
      COALESCE(ti.nombre, 'Otro ingreso')::text,
      COALESCE(ig.observacion, '')::text,
      COALESCE(ac.nombre, 'Sin actividad')::text,
      COALESCE(cd.nombre, 'Sin categoría')::text,
      ig.monto::numeric
    FROM ingresos_generales ig
    LEFT JOIN tipos_ingreso ti ON ti.id = ig.tipo_ingreso_id
    LEFT JOIN actividades ac ON ac.id = ig.actividad_id
    LEFT JOIN categorias_deportivas cd ON cd.id = ig.categoria_id
    WHERE ig.club_id = $1
      AND ig.activo = true
      AND ($2::int IS NULL OR EXTRACT(YEAR FROM ig.fecha) = $2::int)

    UNION ALL

    SELECT
      COALESCE(g.fecha_gasto, g.periodo)::date,
      'Gasto'::text,
      COALESCE(tg.nombre, 'Gasto')::text,
      COALESCE(g.descripcion, '')::text,
      COALESCE(ac.nombre, 'Sin actividad')::text,
      COALESCE(cd.nombre, 'Sin categoría')::text,
      g.monto::numeric
    FROM gastos g
    LEFT JOIN tipos_gasto tg ON tg.id = g.tipo_gasto_id
    LEFT JOIN actividades ac ON ac.id = g.actividad_id
    LEFT JOIN categorias_deportivas cd ON cd.id = g.categoria_id
    WHERE g.club_id = $1
      AND g.activo = true
      AND ($2::int IS NULL OR EXTRACT(YEAR FROM g.periodo) = $2::int)
  `;
}

// GET /club/:clubId/reportes/resultado-actividad?anio=2026|todos
router.get(
  '/:clubId/reportes/resultado-actividad',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = anioIngSocio(req.query.anio);

    try {
      const r = await db.query(
        `
        SELECT
          actividad,
          categoria,
          COALESCE(SUM(CASE WHEN tipo = 'Ingreso' THEN monto ELSE 0 END), 0) AS ingresos,
          COALESCE(SUM(CASE WHEN tipo = 'Gasto'   THEN monto ELSE 0 END), 0) AS gastos
        FROM (${movimientosActividadSQL()}) m
        GROUP BY actividad, categoria
        ORDER BY actividad, categoria
        `,
        [clubId, anio]
      );

      return res.json({
        ok: true,
        rows: r.rows.map(x => ({
          actividad: x.actividad,
          categoria: x.categoria,
          ingresos: Number(x.ingresos),
          gastos: Number(x.gastos),
        })),
      });
    } catch (e) {
      console.error('❌ resultado-actividad', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);

// GET /club/:clubId/reportes/resultado-actividad/detalle?anio=2026|todos&actividad=...&categoria=...
// categoria es opcional: si no viene, trae todas las categorías de la actividad.
router.get(
  '/:clubId/reportes/resultado-actividad/detalle',
  requireAuth,
  requireClubAccess,
  async (req, res) => {
    const { clubId } = req.params;
    const anio = anioIngSocio(req.query.anio);
    const actividad = String(req.query.actividad ?? '');
    const categoria = req.query.categoria === undefined ? null : String(req.query.categoria);

    try {
      const r = await db.query(
        `
        SELECT fecha, tipo, origen, descripcion, categoria, monto
        FROM (${movimientosActividadSQL()}) m
        WHERE actividad = $3
          AND ($4::text IS NULL OR categoria = $4::text)
        ORDER BY fecha DESC
        `,
        [clubId, anio, actividad, categoria]
      );

      return res.json({ ok: true, rows: r.rows });
    } catch (e) {
      console.error('❌ resultado-actividad/detalle', e);
      return res.status(500).json({ ok: false, error: e.message });
    }
  }
);


// ============================================================
// REPORTE: ASISTENCIA A ENTRENAMIENTOS Y PARTIDOS
// ============================================================

// 1) Eventos del mes (para pintar el calendario), filtrados por
//    Actividad + Categoría (+ Actividad adicional opcional).
// GET /:clubId/reportes/asistencia/eventos-mes?anio=&mes=&actividad=&categoria=&actividadAdicional=&anioNacimiento=
router.get('/:clubId/reportes/asistencia/eventos-mes', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { anio, mes, actividad = '', categoria = '', actividadAdicional = '', anioNacimiento = '' } = req.query;

  try {
    if (!anio || !mes || !actividad.trim() || !categoria.trim()) {
      return res.status(400).json({ ok: false, error: 'Faltan anio, mes, actividad y/o categoría' });
    }

    const where = [
      'e.club_id = $1',
      `EXTRACT(YEAR FROM e.fecha) = $2`,
      `EXTRACT(MONTH FROM e.fecha) = $3`,
      'e.actividad = $4',
      'e.categoria = $5'
    ];
    const params = [clubId, Number(anio), Number(mes), actividad, categoria];
    let p = 6;

    if (actividadAdicional.trim()) {
      where.push(`e.actividad_adicional = $${p++}`);
      params.push(actividadAdicional);
    } else {
      where.push(`e.actividad_adicional IS NULL`);
    }

    // El año de nacimiento es parte de la etiqueta del evento (se define
    // al tomar la asistencia): un evento solo aparece si coincide
    // exactamente con el filtro aplicado.
    if (String(anioNacimiento).trim()) {
      where.push(`e.anio_nacimiento_convocado = $${p++}`);
      params.push(Number(anioNacimiento));
    } else {
      where.push(`e.anio_nacimiento_convocado IS NULL`);
    }

    const r = await db.query(
      `
      SELECT
        e.id,
        e.tipo,
        e.fecha,
        COUNT(d.id) FILTER (WHERE d.presente = true)  AS presentes,
        COUNT(d.id) FILTER (WHERE d.presente = false) AS ausentes
      FROM asistencia_eventos e
      LEFT JOIN asistencia_detalle d ON d.evento_id = e.id
      WHERE ${where.join(' AND ')}
      GROUP BY e.id, e.tipo, e.fecha
      ORDER BY e.fecha ASC
      `,
      params
    );

    res.json({ ok: true, eventos: r.rows });
  } catch (e) {
    console.error('❌ reporte asistencia eventos-mes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 2) Detalle de un evento puntual (presentes/ausentes/invitados),
//    para mostrar al hacer click en un día del calendario.
// GET /:clubId/reportes/asistencia/evento/:eventoId
router.get('/:clubId/reportes/asistencia/evento/:eventoId', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, eventoId } = req.params;

  try {
    const rEvento = await db.query(
      `SELECT id, tipo, actividad, actividad_adicional, categoria, fecha
       FROM asistencia_eventos
       WHERE id = $1 AND club_id = $2`,
      [eventoId, clubId]
    );

    if (!rEvento.rowCount) {
      return res.status(404).json({ ok: false, error: 'Evento no encontrado' });
    }

    const rDetalle = await db.query(
      `
      SELECT
        d.socio_id,
        d.categoria_socio,
        d.origen,
        d.presente,
        s.nombre,
        s.apellido,
        s.numero_socio
      FROM asistencia_detalle d
      JOIN socios s ON s.id = d.socio_id
      WHERE d.evento_id = $1
      ORDER BY d.origen ASC, s.apellido ASC, s.nombre ASC
      `,
      [eventoId]
    );

    res.json({ ok: true, evento: rEvento.rows[0], detalle: rDetalle.rows });
  } catch (e) {
    console.error('❌ reporte asistencia evento detalle', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 2b) Matriz Socios x Fechas del mes (reemplaza a los recuadros):
//     filas = socios, columnas = cada entrenamiento/partido del mes,
//     celda = presente/ausente/sin registro, + tally de asistencias/faltas.
// ============================================================
// GET /:clubId/reportes/asistencia/actividades-disponibles
// Devuelve solo las actividades que tienen AL MENOS UN entrenamiento o
// partido cargado (asistencia_eventos), a diferencia del selector de
// "Tomar asistencia" (que muestra todas las actividades configuradas,
// porque ahí todavía no hay nada cargado). Así el reporte no ofrece
// combinaciones vacías.
// ============================================================
router.get('/:clubId/reportes/asistencia/actividades-disponibles', requireAuth, requireClubAccess, async (req, res) => {
  try {
    const { clubId } = req.params;

    const r = await db.query(
      `SELECT DISTINCT e.actividad
         FROM asistencia_eventos e
        WHERE e.club_id = $1 AND e.actividad IS NOT NULL AND e.actividad <> ''
        ORDER BY e.actividad ASC`,
      [clubId]
    );

    res.json({ ok: true, actividades: r.rows.map(row => row.actividad) });
  } catch (e) {
    console.error('❌ reporte asistencia actividades-disponibles', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ============================================================
// GET /:clubId/reportes/asistencia/categorias-disponibles?actividad=X
// Solo las categorías, de esa actividad, que tienen al menos un evento
// cargado.
// ============================================================
router.get('/:clubId/reportes/asistencia/categorias-disponibles', requireAuth, requireClubAccess, async (req, res) => {
  try {
    const { clubId } = req.params;
    const { actividad = '' } = req.query;

    if (!actividad.trim()) {
      return res.status(400).json({ ok: false, error: 'Falta actividad' });
    }

    const r = await db.query(
      `SELECT DISTINCT e.categoria
         FROM asistencia_eventos e
        WHERE e.club_id = $1 AND e.actividad = $2
          AND e.categoria IS NOT NULL AND e.categoria <> ''
        ORDER BY e.categoria ASC`,
      [clubId, actividad]
    );

    res.json({ ok: true, categorias: r.rows.map(row => row.categoria) });
  } catch (e) {
    console.error('❌ reporte asistencia categorias-disponibles', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ============================================================
// GET /:clubId/reportes/asistencia/anios-disponibles?actividad=X&categoria=Y
// Años de nacimiento (de los que se puede filtrar con "Año de nacimiento"
// en el reporte) que efectivamente se usaron al tomar asistencia para esa
// actividad + categoría. El reporte filtra por e.anio_nacimiento_convocado
// EXACTO (ver matriz-mes más abajo), así que acá se listan justamente esos
// valores ya cargados, para no ofrecer años sin ningún evento.
// ============================================================
router.get('/:clubId/reportes/asistencia/anios-disponibles', requireAuth, requireClubAccess, async (req, res) => {
  try {
    const { clubId } = req.params;
    const { actividad = '', categoria = '' } = req.query;

    if (!actividad.trim() || !categoria.trim()) {
      return res.status(400).json({ ok: false, error: 'Faltan actividad y/o categoría' });
    }

    const r = await db.query(
      `SELECT DISTINCT e.anio_nacimiento_convocado AS anio
         FROM asistencia_eventos e
        WHERE e.club_id = $1 AND e.actividad = $2 AND e.categoria = $3
          AND e.anio_nacimiento_convocado IS NOT NULL
        ORDER BY anio DESC`,
      [clubId, actividad, categoria]
    );

    res.json({ ok: true, anios: r.rows.map(row => row.anio) });
  } catch (e) {
    console.error('❌ reporte asistencia anios-disponibles', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /:clubId/reportes/asistencia/matriz-mes?anio=&mes=&actividad=&categoria=&actividadAdicional=&anioNacimiento=&tipo=
router.get('/:clubId/reportes/asistencia/matriz-mes', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { anio, mes, actividad = '', categoria = '', actividadAdicional = '', anioNacimiento = '', tipo = '' } = req.query;

  try {
    if (!anio || !mes || !actividad.trim() || !categoria.trim()) {
      return res.status(400).json({ ok: false, error: 'Faltan anio, mes, actividad y/o categoría' });
    }

    const where = [
      'e.club_id = $1',
      `EXTRACT(YEAR FROM e.fecha) = $2`,
      `EXTRACT(MONTH FROM e.fecha) = $3`,
      'e.actividad = $4',
      'e.categoria = $5'
    ];
    const params = [clubId, Number(anio), Number(mes), actividad, categoria];
    let p = 6;

    if (['entrenamiento', 'partido'].includes(tipo)) {
      where.push(`e.tipo = $${p++}`);
      params.push(tipo);
    }

    if (actividadAdicional.trim()) {
      where.push(`e.actividad_adicional = $${p++}`);
      params.push(actividadAdicional);
    } else {
      where.push(`e.actividad_adicional IS NULL`);
    }

    // El año de nacimiento es parte de la etiqueta del evento (se define
    // al tomar la asistencia), no un filtro sobre los socios: un evento
    // solo aparece si coincide exactamente con el filtro aplicado.
    if (String(anioNacimiento).trim()) {
      where.push(`e.anio_nacimiento_convocado = $${p++}`);
      params.push(Number(anioNacimiento));
    } else {
      where.push(`e.anio_nacimiento_convocado IS NULL`);
    }

    const rEventos = await db.query(
      `
      SELECT id, tipo, fecha
      FROM asistencia_eventos e
      WHERE ${where.join(' AND ')}
      ORDER BY fecha ASC
      `,
      params
    );

    const eventos = rEventos.rows;
    if (!eventos.length) {
      return res.json({ ok: true, eventos: [], socios: [] });
    }

    const eventoIds = eventos.map(e => e.id);

    const rDetalle = await db.query(
      `
      SELECT d.evento_id, d.socio_id, d.presente, s.nombre, s.apellido, s.numero_socio
      FROM asistencia_detalle d
      JOIN socios s ON s.id = d.socio_id
      WHERE d.evento_id = ANY($1::uuid[])
      ORDER BY s.apellido ASC, s.nombre ASC
      `,
      [eventoIds]
    );

    // Armamos: sociosMap { socioId -> { id, nombre, apellido, numero_socio, celdas:{eventoId: bool}, presentes, ausentes } }
    const sociosMap = new Map();

    for (const d of rDetalle.rows) {
      const key = String(d.socio_id);
      if (!sociosMap.has(key)) {
        sociosMap.set(key, {
          id: d.socio_id,
          nombre: d.nombre,
          apellido: d.apellido,
          numero_socio: d.numero_socio,
          celdas: {},
          presentes: 0,
          ausentes: 0
        });
      }
      const s = sociosMap.get(key);
      s.celdas[d.evento_id] = d.presente;
      if (d.presente) s.presentes++; else s.ausentes++;
    }

    const socios = Array.from(sociosMap.values())
      .sort((a, b) => (a.apellido + a.nombre).localeCompare(b.apellido + b.nombre));

    res.json({ ok: true, eventos, socios });
  } catch (e) {
    console.error('❌ reporte asistencia matriz-mes', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/:clubId/reportes/asistencia/socio', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { search = '' } = req.query;

  try {
    if (!search.trim()) {
      return res.status(400).json({ ok: false, error: 'Falta término de búsqueda' });
    }

    const rSocios = await db.query(
      `
      SELECT id, nombre, apellido, numero_socio, categoria, actividad
      FROM socios
      WHERE club_id = $1
        AND (nombre ILIKE $2 OR apellido ILIKE $2 OR dni ILIKE $2 OR numero_socio::text = $3)
      ORDER BY apellido ASC, nombre ASC
      LIMIT 10
      `,
      [clubId, `%${search.trim()}%`, search.trim()]
    );

    if (!rSocios.rowCount) {
      return res.json({ ok: true, socios: [] });
    }

    // Si hay un solo match, ya le traemos el historial directo.
    // Si hay varios, el front elige uno y pide el historial aparte.
    res.json({ ok: true, socios: rSocios.rows });
  } catch (e) {
    console.error('❌ reporte asistencia buscar socio', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /:clubId/reportes/asistencia/socio/:socioId/historial
router.get('/:clubId/reportes/asistencia/socio/:socioId/historial', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, socioId } = req.params;

  try {
    const r = await db.query(
      `
      SELECT
        e.id AS evento_id,
        e.tipo,
        e.actividad,
        e.actividad_adicional,
        e.categoria,
        e.fecha,
        d.origen,
        d.presente
      FROM asistencia_detalle d
      JOIN asistencia_eventos e ON e.id = d.evento_id
      WHERE e.club_id = $1 AND d.socio_id = $2
      ORDER BY e.fecha DESC
      `,
      [clubId, socioId]
    );

    res.json({ ok: true, historial: r.rows });
  } catch (e) {
    console.error('❌ reporte asistencia historial socio', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;