-- Avisos por mail de "pendientes nuevos" activables por usuario admin de cada club.
-- Por defecto TRUE: todos los admin actuales siguen recibiéndolos (nada cambia
-- hasta que el superadmin desactive a alguien desde Gestión de usuarios).
-- Es por club (user_clubs): un mismo usuario puede recibirlos en un club y no en otro.

ALTER TABLE user_clubs
  ADD COLUMN IF NOT EXISTS recibe_avisos_pendientes BOOLEAN NOT NULL DEFAULT TRUE;
