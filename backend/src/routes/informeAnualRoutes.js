// src/routes/informeAnualRoutes.js
// Informe de cierre de año por club. SOLO superadmin (lo revisa Todo Sobre Mi
// Club y se lo entrega al club). Montado en /admin/informe-anual.
//   GET /admin/informe-anual/:clubId/:anio       -> JSON con todos los datos
//   GET /admin/informe-anual/:clubId/:anio/pdf   -> PDF descargable
const express = require('express');
const requireAuth = require('../middleware/requireAuth');
const requireRole = require('../middleware/requireRole');
const svc = require('../services/informeAnualService');
const { generarPdfAnual } = require('../services/informeAnualPdfService');

const router = express.Router();

router.get('/:clubId/:anio', requireAuth, requireRole('superadmin'), async (req, res) => {
  try {
    const informe = await svc.calcularInformeAnual(req.params.clubId, req.params.anio);
    res.json({ ok: true, informe });
  } catch (e) {
    console.error('❌ GET informe anual:', e);
    res.status(e.message === 'Club no encontrado' || e.message === 'Año inválido' ? 400 : 500).json({ ok: false, error: e.message });
  }
});

router.get('/:clubId/:anio/pdf', requireAuth, requireRole('superadmin'), async (req, res) => {
  try {
    const informe = await svc.calcularInformeAnual(req.params.clubId, req.params.anio);
    const pdf = await generarPdfAnual(informe);
    const slug = String(informe.club?.nombre || 'club').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="cierre-${informe.anio}-${slug}.pdf"`);
    res.send(pdf);
  } catch (e) {
    console.error('❌ GET informe anual pdf:', e);
    res.status(e.message === 'Club no encontrado' || e.message === 'Año inválido' ? 400 : 500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
