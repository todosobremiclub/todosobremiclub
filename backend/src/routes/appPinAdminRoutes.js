// src/routes/appPinAdminRoutes.js
//
// Panel del club: estado del código de 4 dígitos de la app de un socio y reseteo.
// (El código lo crea el propio socio en la app; el club solo puede ver si lo tiene y
// reiniciarlo — nunca verlo, porque se guarda hasheado.)
//
// Montado en /club (ver app.js), por lo que ya pasa por clubWritePolicy / clubReadPolicy.

const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();

function requireClubAccess(req, res, next) {
  const { clubId } = req.params;
  const roles = req.user?.roles || [];
  const allowed = roles.some(
    r => String(r.club_id) === String(clubId) || r.role === 'superadmin'
  );
  if (!allowed) return res.status(403).json({ ok: false, error: 'No autorizado para este club' });
  next();
}

// GET /club/:clubId/socios/:id/app-pin
router.get('/:clubId/socios/:id/app-pin', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `SELECT (app_pin_hash IS NOT NULL) AS configurado,
              app_pin_creado_at,
              (app_pin_bloqueado_hasta IS NOT NULL AND app_pin_bloqueado_hasta > NOW()) AS bloqueado,
              app_pin_bloqueado_hasta
         FROM socios
        WHERE id = $1 AND club_id = $2`,
      [id, clubId]
    );
    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'Socio no encontrado' });
    return res.json({ ok: true, ...r.rows[0] });
  } catch (e) {
    console.error('❌ get app-pin', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /club/:clubId/socios/:id/app-pin/reset
// Borra el código: en su próximo ingreso a la app el socio crea uno nuevo.
router.post('/:clubId/socios/:id/app-pin/reset', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `UPDATE socios
          SET app_pin_hash = NULL,
              app_pin_creado_at = NULL,
              app_pin_intentos = 0,
              app_pin_bloqueado_hasta = NULL
        WHERE id = $1 AND club_id = $2`,
      [id, clubId]
    );
    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'Socio no encontrado' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('❌ reset app-pin', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;
