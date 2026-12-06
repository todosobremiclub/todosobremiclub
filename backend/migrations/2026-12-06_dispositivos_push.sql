-- Push directo a cada celular (auditable): registro de dispositivos de la app + resumen por notificación.
-- Seguro de correr más de una vez.

CREATE TABLE IF NOT EXISTS dispositivos_push (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id       UUID NOT NULL REFERENCES clubs(id)  ON DELETE CASCADE,
  socio_id      UUID NOT NULL REFERENCES socios(id) ON DELETE CASCADE,
  token         TEXT NOT NULL,
  plataforma    VARCHAR(10) NULL,
  app_version   VARCHAR(20) NULL,
  activo        BOOLEAN NOT NULL DEFAULT true,
  ultimo_error  TEXT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMP NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_dispositivos_push_token
  ON dispositivos_push (token);

CREATE INDEX IF NOT EXISTS idx_dispositivos_push_club_socio
  ON dispositivos_push (club_id, socio_id) WHERE activo = true;

ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS push_total INTEGER NULL;
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS push_ok INTEGER NULL;
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS push_fallidos INTEGER NULL;
ALTER TABLE notificaciones ADD COLUMN IF NOT EXISTS push_sin_dispositivo INTEGER NULL;
