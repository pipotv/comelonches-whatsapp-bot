-- Tabla para guardar la sesión persistente de WhatsApp (Baileys)
-- Ejecuta este script una sola vez en Supabase -> SQL Editor -> New Query -> Run

create table if not exists public.whatsapp_auth (
  id text primary key,
  data text not null,
  updated_at timestamptz not null default now()
);

-- Seguridad: activar RLS para que nadie público pueda leer la sesión con la anon key
-- (El bot se conecta usando SUPABASE_SERVICE_ROLE_KEY, que tiene acceso seguro desde el servidor)
alter table public.whatsapp_auth enable row level security;
