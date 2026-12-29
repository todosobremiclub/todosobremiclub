-- Código de 4 dígitos de la app de socios (segundo paso después de número + DNI).
-- Correr en DBeaver ANTES de subir el código.
--
-- app_pin_hash:            hash scrypt del código (NULL = el socio todavía no creó uno;
--                          se lo pide crear en el próximo ingreso a la app).
-- app_pin_intentos:        errores seguidos de código.
-- app_pin_bloqueado_hasta: si es futuro, el código está bloqueado por demasiados errores.

ALTER TABLE socios
  ADD COLUMN IF NOT EXISTS app_pin_hash text NULL,
  ADD COLUMN IF NOT EXISTS app_pin_creado_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS app_pin_intentos integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS app_pin_bloqueado_hasta timestamptz NULL;
