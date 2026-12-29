-- Ingresos y gastos: actividad y/o categoría deportiva (ambas OPCIONALES).
-- Correr en DBeaver ANTES de subir el código.
-- ON DELETE SET NULL: si algún día se borra físicamente una actividad/categoría,
-- el ingreso/gasto queda sin clasificar en vez de bloquear el borrado.

ALTER TABLE ingresos_generales
  ADD COLUMN IF NOT EXISTS actividad_id uuid NULL REFERENCES actividades(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS categoria_id uuid NULL REFERENCES categorias_deportivas(id) ON DELETE SET NULL;

ALTER TABLE gastos
  ADD COLUMN IF NOT EXISTS actividad_id uuid NULL REFERENCES actividades(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS categoria_id uuid NULL REFERENCES categorias_deportivas(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ingresos_generales_actividad ON ingresos_generales (club_id, actividad_id) WHERE actividad_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ingresos_generales_categoria ON ingresos_generales (club_id, categoria_id) WHERE categoria_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_gastos_actividad ON gastos (club_id, actividad_id) WHERE actividad_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_gastos_categoria ON gastos (club_id, categoria_id) WHERE categoria_id IS NOT NULL;
