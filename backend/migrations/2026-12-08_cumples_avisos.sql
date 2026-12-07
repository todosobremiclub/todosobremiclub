-- Registro de los avisos automáticos de cumpleaños (uno por club + actividad + día).
-- Sirve para que el aviso salga UNA sola vez por día aunque el servidor se reinicie.
CREATE TABLE IF NOT EXISTS cumples_avisos (
  club_id         uuid        NOT NULL,
  actividad       text        NOT NULL,
  fecha           date        NOT NULL,          -- día (hora Argentina) del cumpleaños
  cantidad        integer,                       -- cuántos socios cumplían en esa actividad
  notificacion_id text,                          -- id de la notificación enviada
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, actividad, fecha)
);
