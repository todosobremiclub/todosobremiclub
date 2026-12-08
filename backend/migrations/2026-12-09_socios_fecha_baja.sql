-- Fecha de baja de los socios (para el "saldo de altas y bajas" del informe mensual).
-- Un trigger la completa sola cada vez que socios.activo pasa de true a false
-- (desde cualquier pantalla, importación o script) y la borra si se reactiva.
-- Los socios que YA estaban inactivos se rellenan con su updated_at (aproximado).

ALTER TABLE socios ADD COLUMN IF NOT EXISTS fecha_baja TIMESTAMPTZ;

UPDATE socios
   SET fecha_baja = COALESCE(updated_at, NOW())
 WHERE activo = false AND fecha_baja IS NULL;

CREATE OR REPLACE FUNCTION socios_marcar_fecha_baja() RETURNS trigger AS $$
BEGIN
  IF NEW.activo = false AND (OLD.activo IS DISTINCT FROM false) THEN
    NEW.fecha_baja := NOW();
  ELSIF NEW.activo = true AND OLD.activo = false THEN
    NEW.fecha_baja := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_socios_fecha_baja ON socios;
CREATE TRIGGER trg_socios_fecha_baja
  BEFORE UPDATE OF activo ON socios
  FOR EACH ROW EXECUTE FUNCTION socios_marcar_fecha_baja();

CREATE INDEX IF NOT EXISTS socios_club_fecha_baja_idx ON socios (club_id, fecha_baja) WHERE fecha_baja IS NOT NULL;
