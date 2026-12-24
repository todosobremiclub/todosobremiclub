const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();

const GRUPO_FAMILIAR_NOMBRE = 'Grupo Familiar';

// ===============================
// Helper: validar acceso al club
// ===============================
function requireClubAccess(req, res, next) {
  const { clubId } = req.params;
  const roles = req.user?.roles || [];
  const allowed = roles.some(r =>
  r.role === 'superadmin' ||
  String(r.club_id) === String(clubId)
);

  if (!allowed) return res.status(403).json({ ok: false, error: 'No autorizado para este club' });
  next();
}

function isMissingRelation(err) {
  return err && err.code === '42P01'; // relation does not exist
}

/* ============================================================
   CUOTAS
   GET  /club/:clubId/config/cuotas
   POST /club/:clubId/config/cuotas/:mes
============================================================ */
router.get('/:clubId/config/cuotas', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `SELECT mes, monto
       FROM cuotas_mensuales
       WHERE club_id = $1
       ORDER BY mes ASC`,
      [clubId]
    );
    res.json({ ok: true, cuotas: r.rows });
  } catch (e) {
    console.error('❌ get cuotas', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/cuotas/:mes', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, mes } = req.params;
  const { monto } = req.body || {};
  try {
    const mesNum = Number(mes);
    if (!mesNum || mesNum < 1 || mesNum > 12) {
      return res.status(400).json({ ok: false, error: 'Mes inválido' });
    }
    if (monto !== null && (isNaN(monto) || Number(monto) < 0)) {
      return res.status(400).json({ ok: false, error: 'Monto inválido' });
    }

    const r = await db.query(
      `
      INSERT INTO cuotas_mensuales (club_id, mes, monto, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (club_id, mes)
      DO UPDATE SET monto = EXCLUDED.monto, updated_at = NOW()
      RETURNING mes, monto
      `,
      [clubId, mesNum, monto]
    );

    res.json({ ok: true, cuota: r.rows[0] });
  } catch (e) {
    console.error('❌ save cuota', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

const {
  validarRango,
  assertSinSuperposicion,
  recalcularCategoriasPorEdad
} = require('../services/categoriasEdadService'); // ✅ NUEVO: categorías por rango de edad

/* ============================================================
   CATEGORÍAS (por club)
   GET/POST/PUT/DELETE /club/:clubId/config/categorias
============================================================ */
router.get('/:clubId/config/categorias', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `SELECT id, nombre, edad_desde, edad_hasta
       FROM categorias_deportivas
       WHERE club_id = $1 AND activo = true
       ORDER BY nombre ASC`,
      [clubId]
    );
    res.json({ ok: true, categorias: r.rows });
  } catch (e) {
    if (isMissingRelation(e)) return res.json({ ok: true, categorias: [] });
    console.error('❌ get categorias', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/categorias', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre, edad_desde, edad_hasta } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    // ✅ NUEVO: rango de edad opcional (ambos vacíos = categoría sin edad)
    const { desde, hasta } = validarRango(edad_desde, edad_hasta);
    await assertSinSuperposicion(db, { clubId, desde, hasta });

    // ✅ NUEVO: "eliminar" una categoría solo la desactiva (activo=false) y el nombre queda
    // reservado en la base. Si se vuelve a crear una con el mismo nombre que había sido
    // eliminada, se REACTIVA (con el rango de edad nuevo) en vez de fallar con "ya existe".
    // Si ya hay una ACTIVA con ese nombre, sigue avisando que ya existe (error 23505 / 409).
    const nombreLimpio = nombre.trim();
    const rInactiva = await db.query(
      `SELECT id FROM categorias_deportivas
       WHERE club_id = $1 AND activo = false AND lower(btrim(nombre)) = lower($2)
       ORDER BY updated_at DESC NULLS LAST
       LIMIT 1`,
      [clubId, nombreLimpio]
    );

    let r;
    if (rInactiva.rowCount) {
      r = await db.query(
        `UPDATE categorias_deportivas
         SET nombre = $3, activo = true, edad_desde = $4, edad_hasta = $5, updated_at = NOW()
         WHERE id = $1 AND club_id = $2
         RETURNING id, nombre, edad_desde, edad_hasta`,
        [rInactiva.rows[0].id, clubId, nombreLimpio, desde, hasta]
      );
    } else {
      r = await db.query(
        `INSERT INTO categorias_deportivas (id, club_id, nombre, activo, edad_desde, edad_hasta, updated_at)
         VALUES (gen_random_uuid(), $1, $2, true, $3, $4, NOW())
         RETURNING id, nombre, edad_desde, edad_hasta`,
        [clubId, nombreLimpio, desde, hasta]
      );
    }

    // ✅ NUEVO: si la categoría tiene rango de edad, acomoda a los socios que corresponda
    let sociosActualizados = 0;
    if (desde !== null || hasta !== null) {
      sociosActualizados = await recalcularCategoriasPorEdad(db, clubId);
    }

    res.json({ ok: true, categoria: r.rows[0], sociosActualizados });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ ok: false, error: e.message });
    if (isMissingRelation(e)) return res.status(500).json({ ok: false, error: 'Falta tabla categorias_deportivas en la DB' });
    console.error('❌ create categoria', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'La categoría ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/categorias/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre, edad_desde, edad_hasta } = req.body ?? {};

  try {
    const nuevoNombre = (nombre ?? '').trim();
    if (!nuevoNombre) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    // ✅ NUEVO: rango de edad opcional (ambos vacíos = categoría sin edad)
    const { desde, hasta } = validarRango(edad_desde, edad_hasta);
    await assertSinSuperposicion(db, { clubId, excluirId: id, desde, hasta });

    // 1) Traer nombre anterior (para poder actualizar socios que lo usaban)
    const rPrev = await db.query(
      `SELECT nombre FROM categorias_deportivas WHERE id=$1 AND club_id=$2 LIMIT 1`,
      [id, clubId]
    );
    if (!rPrev.rowCount) return res.status(404).json({ ok: false, error: 'No encontrada' });

    const nombreAnterior = (rPrev.rows[0].nombre ?? '').trim();

    // 2) Transacción: update categoría + update socios
    await db.query('BEGIN');

    const r = await db.query(
      `
      UPDATE categorias_deportivas
      SET nombre=$1, edad_desde=$4, edad_hasta=$5, updated_at=NOW()
      WHERE id=$2 AND club_id=$3
      RETURNING id, nombre, edad_desde, edad_hasta
      `,
      [nuevoNombre, id, clubId, desde, hasta]
    );

    // 3) Propagar a socios (solo los del club y que tenían el nombre anterior)
    // Nota: usamos trim para evitar fallas por espacios cargados
    const rSoc = await db.query(
      `
      UPDATE socios
      SET categoria = $1
      WHERE club_id = $2
        AND btrim(categoria) = $3
      `,
      [nuevoNombre, clubId, nombreAnterior]
    );

    await db.query('COMMIT');

    // ✅ NUEVO: con el rango (nuevo o modificado) acomodamos a los socios que
    // no tienen la categoría "a mano". Si falla, la categoría ya se guardó bien.
    let sociosPorEdad = 0;
    try {
      sociosPorEdad = await recalcularCategoriasPorEdad(db, clubId);
    } catch (eRec) {
      console.error('⚠️ No se pudo recalcular categorías por edad:', eRec.message);
    }

    return res.json({
      ok: true,
      categoria: r.rows[0],
      sociosActualizados: rSoc.rowCount,
      sociosReasignadosPorEdad: sociosPorEdad
    });
  } catch (e) {
    try { await db.query('ROLLBACK'); } catch {}
    if (e.status) return res.status(e.status).json({ ok: false, error: e.message });
    console.error('❌ update categoria', e);
    if (isMissingRelation(e)) {
      return res.status(500).json({ ok: false, error: 'Falta tabla categorias_deportivas en la DB' });
    }
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'La categoría ya existe' });
    return res.status(500).json({ ok: false, error: e.message });
  }
});
router.delete('/:clubId/config/categorias/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `UPDATE categorias_deportivas
       SET activo=false, updated_at=NOW()
       WHERE id=$1 AND club_id=$2`,
      [id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrada' });
    res.json({ ok: true });
  } catch (e) {
    if (isMissingRelation(e)) return res.status(500).json({ ok: false, error: 'Falta tabla categorias_deportivas en la DB' });
    console.error('❌ delete categoria', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   ACTIVIDADES (por club)
   GET/POST/PUT/DELETE /club/:clubId/config/actividades
============================================================ */
router.get('/:clubId/config/actividades', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `
      SELECT
        id,
        nombre,
        precio_mensual,
        modalidad_pago
      FROM actividades
      WHERE club_id = $1 AND activo = true
      ORDER BY nombre ASC
      `,
      [clubId]
    );
    res.json({ ok: true, actividades: r.rows });
  } catch (e) {
    if (isMissingRelation(e)) return res.json({ ok: true, actividades: [] });
    console.error('❌ get actividades', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/actividades', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre, precio_mensual, modalidad_pago } = req.body ?? {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

if (String(nombre).trim() === GRUPO_FAMILIAR_NOMBRE) {
  return res.status(400).json({
    ok: false,
    error: 'La actividad Grupo Familiar se administra únicamente con el check correspondiente'
  });
}

let precioNum = null;
if (precio_mensual !== undefined && precio_mensual !== null && String(precio_mensual).trim() !== '') {
  const parsed = Number(precio_mensual);
  if (Number.isNaN(parsed) || parsed < 0) {
    return res.status(400).json({ ok: false, error: 'precio_mensual inválido (debe ser número >= 0)' });
  }
  precioNum = parsed;
}

const modalidadPagoVal = (modalidad_pago === 'por_clases') ? 'por_clases' : 'mensual';

    const r = await db.query(
  `
  INSERT INTO actividades (
    id,
    club_id,
    nombre,
    precio_mensual,
    modalidad_pago,
    activo,
    updated_at
  )
  VALUES (
    gen_random_uuid(),
    $1,
    $2,
    $3,
    $4,
    true,
    NOW()
  )
  RETURNING
    id,
    nombre,
    precio_mensual,
    modalidad_pago
  `,
  [clubId, nombre.trim(), precioNum, modalidadPagoVal]
);
    res.json({ ok: true, actividad: r.rows[0] });
  } catch (e) {
    if (isMissingRelation(e)) {
      return res.status(500).json({ ok: false, error: 'Falta tabla actividades en la DB' });
    }
    console.error('❌ create actividad', e);
    if (e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'La actividad ya existe' });
    }
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/actividades/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre, precio_mensual, modalidad_pago } = req.body ?? {};

  try {
    let precioNum = null;
    if (precio_mensual !== undefined && precio_mensual !== null && String(precio_mensual).trim() !== '') {
      const parsed = Number(precio_mensual);
      if (Number.isNaN(parsed) || parsed < 0) {
        return res.status(400).json({
          ok: false,
          error: 'precio_mensual inválido (debe ser número >= 0)'
        });
      }
      precioNum = parsed;
    }

    const modalidadPagoVal = (modalidad_pago === 'por_clases') ? 'por_clases' : 'mensual';

    const rPrev = await db.query(
      `SELECT nombre FROM actividades WHERE id = $1 AND club_id = $2 LIMIT 1`,
      [id, clubId]
    );

    if (!rPrev.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    const nombreAnterior = String(rPrev.rows[0].nombre ?? '').trim();
    const esGrupoFamiliar = nombreAnterior === GRUPO_FAMILIAR_NOMBRE;

    if (esGrupoFamiliar) {
      const rAct = await db.query(
        `
        UPDATE actividades
        SET precio_mensual = $1,
            updated_at = NOW()
        WHERE id = $2 AND club_id = $3
        RETURNING id, nombre, precio_mensual, modalidad_pago
        `,
        [precioNum, id, clubId]
      );

      return res.json({
        ok: true,
        actividad: rAct.rows[0],
        sociosActualizados: 0
      });
    }

    const nuevoNombre = (nombre ?? '').trim();
    if (!nuevoNombre) {
      return res.status(400).json({ ok: false, error: 'Falta nombre' });
    }

    if (nuevoNombre === GRUPO_FAMILIAR_NOMBRE) {
      return res.status(400).json({
        ok: false,
        error: 'La actividad Grupo Familiar se administra únicamente con el check correspondiente'
      });
    }

    await db.query('BEGIN');

    const rAct = await db.query(
      `
      UPDATE actividades
      SET nombre = $1,
          precio_mensual = $2,
          modalidad_pago = $3,
          updated_at = NOW()
      WHERE id = $4 AND club_id = $5
      RETURNING id, nombre, precio_mensual, modalidad_pago
      `,
      [nuevoNombre, precioNum, modalidadPagoVal, id, clubId]
    );

    const rSocios = await db.query(
      `
      UPDATE socios
      SET actividad = $1
      WHERE club_id = $2
        AND btrim(actividad) = $3
      `,
      [nuevoNombre, clubId, nombreAnterior]
    );

    await db.query('COMMIT');

    return res.json({
      ok: true,
      actividad: rAct.rows[0],
      sociosActualizados: rSocios.rowCount
    });

  } catch (e) {
    try { await db.query('ROLLBACK'); } catch {}
    console.error('❌ update actividad', e);

    if (e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'La actividad ya existe' });
    }

    return res.status(500).json({ ok: false, error: e.message });
  }
});



router.delete('/:clubId/config/actividades/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;

  try {
    const rPrev = await db.query(
      `SELECT nombre FROM actividades WHERE id = $1 AND club_id = $2 LIMIT 1`,
      [id, clubId]
    );

    if (!rPrev.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    const nombreActividad = String(rPrev.rows[0].nombre ?? '').trim();

    if (nombreActividad === GRUPO_FAMILIAR_NOMBRE) {
      return res.status(400).json({
        ok: false,
        error: 'La actividad Grupo Familiar no se elimina manualmente. Usá el check correspondiente.'
      });
    }

    const r = await db.query(
      `
      UPDATE actividades
      SET activo = false, updated_at = NOW()
      WHERE id = $1 AND club_id = $2
      `,
      [id, clubId]
    );

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    res.json({ ok: true });

  } catch (e) {
    if (isMissingRelation(e)) {
      return res.status(500).json({ ok: false, error: 'Falta tabla actividades en la DB' });
    }
    console.error('❌ delete actividad', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   ACTIVIDADES ADICIONALES (por club)
   GET/POST/PUT/DELETE /club/:clubId/config/actividades-adicionales
============================================================ */
router.get('/:clubId/config/actividades-adicionales', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `
      SELECT
        id,
        nombre,
        precio_mensual,
        modalidad_pago
      FROM actividades_adicionales
      WHERE club_id = $1 AND activo = true
      ORDER BY nombre ASC
      `,
      [clubId]
    );
    res.json({ ok: true, actividades: r.rows });
  } catch (e) {
    if (isMissingRelation(e)) return res.json({ ok: true, actividades: [] });
    console.error('❌ get actividades adicionales', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/actividades-adicionales', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre, precio_mensual, modalidad_pago } = req.body ?? {};

  try {
    if (!nombre?.trim()) {
      return res.status(400).json({ ok: false, error: 'Falta nombre' });
    }

    let precioNum = null;
    if (precio_mensual !== undefined && precio_mensual !== null && String(precio_mensual).trim() !== '') {
      const parsed = Number(precio_mensual);
      if (Number.isNaN(parsed) || parsed < 0) {
        return res.status(400).json({
          ok: false,
          error: 'precio_mensual inválido (debe ser número >= 0)'
        });
      }
      precioNum = parsed;
    }

    const modalidadPagoVal = (modalidad_pago === 'por_clases') ? 'por_clases' : 'mensual';

    const r = await db.query(
      `
      INSERT INTO actividades_adicionales (
        id,
        club_id,
        nombre,
        precio_mensual,
        modalidad_pago,
        activo,
        updated_at
      )
      VALUES (
        gen_random_uuid(),
        $1,
        $2,
        $3,
        $4,
        true,
        NOW()
      )
      RETURNING
        id,
        nombre,
        precio_mensual,
        modalidad_pago
      `,
      [clubId, nombre.trim(), precioNum, modalidadPagoVal]
    );

    res.json({ ok: true, actividad: r.rows[0] });
  } catch (e) {
    if (isMissingRelation(e)) {
      return res.status(500).json({ ok: false, error: 'Falta tabla actividades_adicionales en la DB' });
    }
    console.error('❌ create actividad adicional', e);
    if (e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'La actividad adicional ya existe' });
    }
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/actividades-adicionales/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre, precio_mensual, modalidad_pago } = req.body ?? {};

  try {
    const nuevoNombre = (nombre ?? '').trim();
    if (!nuevoNombre) {
      return res.status(400).json({ ok: false, error: 'Falta nombre' });
    }

    let precioNum = null;
    if (precio_mensual !== undefined && precio_mensual !== null && String(precio_mensual).trim() !== '') {
      const parsed = Number(precio_mensual);
      if (Number.isNaN(parsed) || parsed < 0) {
        return res.status(400).json({
          ok: false,
          error: 'precio_mensual inválido (debe ser número >= 0)'
        });
      }
      precioNum = parsed;
    }

    const modalidadPagoVal = (modalidad_pago === 'por_clases') ? 'por_clases' : 'mensual';

    const r = await db.query(
      `
      UPDATE actividades_adicionales
      SET nombre = $1,
          precio_mensual = $2,
          modalidad_pago = $3,
          updated_at = NOW()
      WHERE id = $4 AND club_id = $5
      RETURNING id, nombre, precio_mensual, modalidad_pago
      `,
      [nuevoNombre, precioNum, modalidadPagoVal, id, clubId]
    );

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    res.json({ ok: true, actividad: r.rows[0] });
  } catch (e) {
    if (isMissingRelation(e)) {
      return res.status(500).json({ ok: false, error: 'Falta tabla actividades_adicionales en la DB' });
    }
    console.error('❌ update actividad adicional', e);
    if (e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'La actividad adicional ya existe' });
    }
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/:clubId/config/actividades-adicionales/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;

  try {
    const r = await db.query(
      `
      UPDATE actividades_adicionales
      SET activo = false, updated_at = NOW()
      WHERE id = $1 AND club_id = $2
      `,
      [id, clubId]
    );

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    res.json({ ok: true });
  } catch (e) {
    if (isMissingRelation(e)) {
      return res.status(500).json({ ok: false, error: 'Falta tabla actividades_adicionales en la DB' });
    }
    console.error('❌ delete actividad adicional', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/grupo-familiar', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { enabled } = req.body ?? {};

  try {
    if (enabled) {
      const rExiste = await db.query(
        `
        SELECT id
        FROM actividades
        WHERE club_id = $1
          AND nombre = $2
        LIMIT 1
        `,
        [clubId, GRUPO_FAMILIAR_NOMBRE]
      );

      if (rExiste.rowCount) {
        await db.query(
          `
          UPDATE actividades
          SET activo = true,
              updated_at = NOW()
          WHERE club_id = $1
            AND nombre = $2
          `,
          [clubId, GRUPO_FAMILIAR_NOMBRE]
        );
      } else {
        await db.query(
          `
          INSERT INTO actividades (
            id,
            club_id,
            nombre,
            precio_mensual,
            activo,
            updated_at
          )
          VALUES (
            gen_random_uuid(),
            $1,
            $2,
            0,
            true,
            NOW()
          )
          `,
          [clubId, GRUPO_FAMILIAR_NOMBRE]
        );
      }
    } else {
      await db.query(
        `
        UPDATE actividades
        SET activo = false,
            updated_at = NOW()
        WHERE club_id = $1
          AND nombre = $2
        `,
        [clubId, GRUPO_FAMILIAR_NOMBRE]
      );
    }

    return res.json({ ok: true });

  } catch (e) {
    console.error('❌ grupo familiar toggle', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});


/* ============================================================
 EXCEPCIONES DE CUOTA
 GET/POST/PUT/DELETE /club/:clubId/config/excepciones-cuota
============================================================ */
router.get('/:clubId/config/excepciones-cuota', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(`
      SELECT id, nombre, monto
      FROM excepciones_cuota
      WHERE club_id = $1 AND activo = true
      ORDER BY nombre ASC
    `, [clubId]);
    res.json({ ok: true, excepciones: r.rows });
  } catch (e) {
    if (isMissingRelation(e)) return res.json({ ok: true, excepciones: [] });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/excepciones-cuota', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre, monto } = req.body ?? {};

  if (!nombre?.trim()) {
    return res.status(400).json({ ok: false, error: 'Falta nombre' });
  }
  if (monto == null || isNaN(monto) || Number(monto) < 0) {
    return res.status(400).json({ ok: false, error: 'Monto inválido' });
  }

  try {
    const r = await db.query(`
      INSERT INTO excepciones_cuota (id, club_id, nombre, monto, activo)
      VALUES (gen_random_uuid(), $1, $2, $3, true)
      RETURNING id, nombre, monto
    `, [clubId, nombre.trim(), monto]);

    res.json({ ok: true, excepcion: r.rows[0] });
  } catch (e) {
    if (e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'La excepción ya existe' });
    }
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/excepciones-cuota/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre, monto } = req.body ?? {};

  if (!nombre?.trim()) {
    return res.status(400).json({ ok: false, error: 'Falta nombre' });
  }
  if (monto == null || isNaN(monto) || Number(monto) < 0) {
    return res.status(400).json({ ok: false, error: 'Monto inválido' });
  }

  try {
    const r = await db.query(`
      UPDATE excepciones_cuota
      SET nombre = $1, monto = $2, updated_at = NOW()
      WHERE id = $3 AND club_id = $4
      RETURNING id, nombre, monto
    `, [nombre.trim(), monto, id, clubId]);

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    res.json({ ok: true, excepcion: r.rows[0] });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/:clubId/config/excepciones-cuota/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;

  try {
    const r = await db.query(`
      UPDATE excepciones_cuota
      SET activo = false, updated_at = NOW()
      WHERE id = $1 AND club_id = $2
    `, [id, clubId]);

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrada' });
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('❌ delete excepcion-cuota', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   TIPOS DE GASTO
   GET/POST/PUT/DELETE /club/:clubId/config/tipos-gasto
============================================================ */
router.get('/:clubId/config/tipos-gasto', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `SELECT id, nombre, monto
       FROM tipos_gasto
       WHERE club_id = $1 AND activo = true
       ORDER BY nombre ASC`,
      [clubId]
    );
    res.json({ ok: true, tipos: r.rows });
  } catch (e) {
    if (isMissingRelation(e)) return res.json({ ok: true, tipos: [] });
    console.error('❌ get tipos-gasto', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/tipos-gasto', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre, monto } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    // ✅ NUEVO: "monto" es opcional — si viene, queda guardado como el monto
    // habitual de este tipo de gasto, para autocompletar el formulario de
    // "Registrar gasto" (ver gastos.js). Si no viene, queda en NULL y el
    // formulario no autocompleta nada para este tipo.
    const montoNum = (monto === '' || monto === null || monto === undefined) ? null : Number(monto);
    if (montoNum !== null && (Number.isNaN(montoNum) || montoNum < 0)) {
      return res.status(400).json({ ok: false, error: 'Monto inválido' });
    }

    const r = await db.query(
      `INSERT INTO tipos_gasto (id, club_id, nombre, monto, activo, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, true, NOW())
       RETURNING id, nombre, monto`,
      [clubId, nombre.trim(), montoNum]
    );

    res.json({ ok: true, tipo: r.rows[0] });
  } catch (e) {
    if (isMissingRelation(e)) return res.status(500).json({ ok: false, error: 'Falta tabla tipos_gasto en la DB' });
    console.error('❌ create tipo-gasto', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'El tipo ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/tipos-gasto/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre, monto } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    // ✅ NUEVO: mismo criterio que al crear — monto opcional.
    const montoNum = (monto === '' || monto === null || monto === undefined) ? null : Number(monto);
    if (montoNum !== null && (Number.isNaN(montoNum) || montoNum < 0)) {
      return res.status(400).json({ ok: false, error: 'Monto inválido' });
    }

    const r = await db.query(
      `UPDATE tipos_gasto
       SET nombre=$1, monto=$2, updated_at=NOW()
       WHERE id=$3 AND club_id=$4
       RETURNING id, nombre, monto`,
      [nombre.trim(), montoNum, id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({ ok: true, tipo: r.rows[0] });
  } catch (e) {
    if (isMissingRelation(e)) return res.status(500).json({ ok: false, error: 'Falta tabla tipos_gasto en la DB' });
    console.error('❌ update tipo-gasto', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'El tipo ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/:clubId/config/tipos-gasto/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `UPDATE tipos_gasto
       SET activo=false, updated_at=NOW()
       WHERE id=$1 AND club_id=$2`,
      [id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({ ok: true });
  } catch (e) {
    if (isMissingRelation(e)) return res.status(500).json({ ok: false, error: 'Falta tabla tipos_gasto en la DB' });
    console.error('❌ delete tipo-gasto', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   TIPOS DE INGRESO
   GET /club/:clubId/config/tipos-ingreso
   POST /club/:clubId/config/tipos-ingreso
   PUT /club/:clubId/config/tipos-ingreso/:id
   DELETE /club/:clubId/config/tipos-ingreso/:id
============================================================ */

router.get('/:clubId/config/tipos-ingreso', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `SELECT id, nombre, monto
       FROM tipos_ingreso
       WHERE club_id = $1 AND activo = true
       ORDER BY nombre ASC`,
      [clubId]
    );
    res.json({ ok: true, tipos: r.rows });
  } catch (e) {
    console.error('❌ get tipos-ingreso', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/tipos-ingreso', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre, monto } = req.body || {};
  try {
    if (!nombre?.trim()) {
      return res.status(400).json({ ok: false, error: 'Falta nombre' });
    }

    // ✅ NUEVO: "monto" es opcional — si viene, queda guardado como el monto
    // habitual de este tipo de ingreso, para autocompletar el formulario de
    // "Registrar ingreso" (ver pagos.js). Si no viene, queda en NULL.
    const montoNum = (monto === '' || monto === null || monto === undefined) ? null : Number(monto);
    if (montoNum !== null && (Number.isNaN(montoNum) || montoNum < 0)) {
      return res.status(400).json({ ok: false, error: 'Monto inválido' });
    }

    const r = await db.query(
      `INSERT INTO tipos_ingreso (id, club_id, nombre, monto, activo, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, true, NOW())
       RETURNING id, nombre, monto`,
      [clubId, nombre.trim(), montoNum]
    );

    res.json({ ok: true, tipo: r.rows[0] });
  } catch (e) {
    if (e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'El tipo ya existe' });
    }
    console.error('❌ create tipo-ingreso', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/tipos-ingreso/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre, monto } = req.body || {};
  try {
    if (!nombre?.trim()) {
      return res.status(400).json({ ok: false, error: 'Falta nombre' });
    }

    // ✅ NUEVO: mismo criterio que al crear — monto opcional.
    const montoNum = (monto === '' || monto === null || monto === undefined) ? null : Number(monto);
    if (montoNum !== null && (Number.isNaN(montoNum) || montoNum < 0)) {
      return res.status(400).json({ ok: false, error: 'Monto inválido' });
    }

    const r = await db.query(
      `UPDATE tipos_ingreso
       SET nombre = $1, monto = $2
       WHERE id = $3 AND club_id = $4
       RETURNING id, nombre, monto`,
      [nombre.trim(), montoNum, id, clubId]
    );

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrado' });
    }

    res.json({ ok: true, tipo: r.rows[0] });
  } catch (e) {
    console.error('❌ update tipo-ingreso', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/:clubId/config/tipos-ingreso/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `UPDATE tipos_ingreso
       SET activo = false
       WHERE id = $1 AND club_id = $2`,
      [id, clubId]
    );

    if (!r.rowCount) {
      return res.status(404).json({ ok: false, error: 'No encontrado' });
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('❌ delete tipo-ingreso', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   RESPONSABLES DEL GASTO
   GET/POST/PUT/DELETE /club/:clubId/config/responsables
============================================================ */
router.get('/:clubId/config/responsables', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `SELECT id, nombre
       FROM responsables_gasto
       WHERE club_id = $1 AND activo = true
       ORDER BY nombre ASC`,
      [clubId]
    );
    res.json({ ok: true, responsables: r.rows });
  } catch (e) {
    console.error('❌ get responsables', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/responsables', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    const r = await db.query(
      `INSERT INTO responsables_gasto (id, club_id, nombre, activo, updated_at)
       VALUES (gen_random_uuid(), $1, $2, true, NOW())
       RETURNING id, nombre`,
      [clubId, nombre.trim()]
    );

    res.json({ ok: true, responsable: r.rows[0] });
  } catch (e) {
    console.error('❌ create responsable', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'El responsable ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/responsables/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    const r = await db.query(
      `UPDATE responsables_gasto
       SET nombre=$1, updated_at=NOW()
       WHERE id=$2 AND club_id=$3
       RETURNING id, nombre`,
      [nombre.trim(), id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({ ok: true, responsable: r.rows[0] });
  } catch (e) {
    console.error('❌ update responsable', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'El responsable ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/:clubId/config/responsables/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `UPDATE responsables_gasto
       SET activo=false, updated_at=NOW()
       WHERE id=$1 AND club_id=$2`,
      [id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({ ok: true });
  } catch (e) {
    console.error('❌ delete responsable', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
   TIPOS DE PRODUCTO (TIENDA ONLINE)
   GET/POST/PUT/DELETE /club/:clubId/config/tienda-categorias
   Se usan para "tipificar" cada producto al publicarlo/editarlo en la
   sección Tienda (ver POST/PUT /club/:clubId/tienda/productos en
   tiendaRoutes.js). Mismo patrón que "Cuentas $" (responsables_gasto).
============================================================ */
router.get('/:clubId/config/tienda-categorias', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  try {
    const r = await db.query(
      `SELECT id, nombre
       FROM tienda_categorias
       WHERE club_id = $1 AND activo = true
       ORDER BY nombre ASC`,
      [clubId]
    );
    res.json({ ok: true, categorias: r.rows });
  } catch (e) {
    console.error('❌ get tienda-categorias', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/:clubId/config/tienda-categorias', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId } = req.params;
  const { nombre } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    const r = await db.query(
      `INSERT INTO tienda_categorias (id, club_id, nombre, activo, updated_at)
       VALUES (gen_random_uuid(), $1, $2, true, NOW())
       RETURNING id, nombre`,
      [clubId, nombre.trim()]
    );

    res.json({ ok: true, categoria: r.rows[0] });
  } catch (e) {
    console.error('❌ create tienda-categoria', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'Esa tipificación ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/config/tienda-categorias/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  const { nombre } = req.body || {};
  try {
    if (!nombre?.trim()) return res.status(400).json({ ok: false, error: 'Falta nombre' });

    const r = await db.query(
      `UPDATE tienda_categorias
       SET nombre=$1, updated_at=NOW()
       WHERE id=$2 AND club_id=$3
       RETURNING id, nombre`,
      [nombre.trim(), id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({ ok: true, categoria: r.rows[0] });
  } catch (e) {
    console.error('❌ update tienda-categoria', e);
    if (e.code === '23505') return res.status(409).json({ ok: false, error: 'Esa tipificación ya existe' });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/:clubId/config/tienda-categorias/:id', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, id } = req.params;
  try {
    const r = await db.query(
      `UPDATE tienda_categorias
       SET activo=false, updated_at=NOW()
       WHERE id=$1 AND club_id=$2`,
      [id, clubId]
    );

    if (!r.rowCount) return res.status(404).json({ ok: false, error: 'No encontrado' });
    res.json({ ok: true });
  } catch (e) {
    console.error('❌ delete tienda-categoria', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================================================
 AYUDA — avance del asistente "Configuración inicial" (y otras guías)
 GET /club/:clubId/ayuda/progreso/:guia
 PUT /club/:clubId/ayuda/progreso/:guia
 Tabla: ayuda_progreso (migración 2026-11-11_ayuda_progreso.sql).
 Si la tabla no existe, GET devuelve progreso null y el panel
 guarda el avance en el navegador.
============================================================ */
const GUIA_AYUDA_RE = /^[a-z0-9_]{1,40}$/;

function sanitizarMapaAyuda(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const k of Object.keys(obj).slice(0, 40)) {
    if (!/^[a-z0-9_]{1,40}$/.test(k)) continue;
    const v = obj[k];
    if (typeof v === 'string' && v.length <= 20) out[k] = v;
  }
  return out;
}

router.get('/:clubId/ayuda/progreso/:guia', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, guia } = req.params;
  if (!GUIA_AYUDA_RE.test(guia)) return res.status(400).json({ ok: false, error: 'Guía inválida' });
  try {
    const r = await db.query(
      `SELECT paso_actual, pasos, respuestas, completado, updated_at
       FROM ayuda_progreso
       WHERE club_id = $1 AND guia = $2`,
      [clubId, guia]
    );
    res.json({ ok: true, progreso: r.rows[0] ?? null });
  } catch (e) {
    if (isMissingRelation(e)) return res.json({ ok: true, progreso: null });
    console.error('❌ get ayuda progreso', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.put('/:clubId/ayuda/progreso/:guia', requireAuth, requireClubAccess, async (req, res) => {
  const { clubId, guia } = req.params;
  if (!GUIA_AYUDA_RE.test(guia)) return res.status(400).json({ ok: false, error: 'Guía inválida' });
  const b = req.body ?? {};
  const paso = (typeof b.paso_actual === 'string' && /^[a-z0-9_]{1,40}$/.test(b.paso_actual)) ? b.paso_actual : null;
  const pasos = sanitizarMapaAyuda(b.pasos);
  const respuestas = sanitizarMapaAyuda(b.respuestas);
  const completado = b.completado === true;
  try {
    const r = await db.query(
      `INSERT INTO ayuda_progreso (club_id, guia, paso_actual, pasos, respuestas, completado, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, NOW())
       ON CONFLICT (club_id, guia) DO UPDATE
         SET paso_actual = EXCLUDED.paso_actual,
             pasos       = EXCLUDED.pasos,
             respuestas  = EXCLUDED.respuestas,
             completado  = EXCLUDED.completado,
             updated_at  = NOW()
       RETURNING paso_actual, pasos, respuestas, completado, updated_at`,
      [clubId, guia, paso, JSON.stringify(pasos), JSON.stringify(respuestas), completado]
    );
    res.json({ ok: true, progreso: r.rows[0] });
  } catch (e) {
    if (isMissingRelation(e)) return res.status(500).json({ ok: false, error: 'Falta tabla ayuda_progreso en la DB' });
    console.error('❌ put ayuda progreso', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

module.exports = router;