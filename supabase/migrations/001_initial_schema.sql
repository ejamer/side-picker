-- Enable pgcrypto for SHA-256 hashing used in verify_otp
create extension if not exists pgcrypto;

-- Organizer-owned sessions
create table sessions (
  id text primary key,
  organizer_id uuid references auth.users(id) not null,
  session_name text,
  game_title text,
  factions jsonb not null default '[]',
  mode text not null default 'anon-closed',     -- 'verified' | 'anon-closed' | 'anon-open'
  opt_mode text not null default 'total',       -- 'total' | 'fairness'
  discord_url text,
  discord_enabled boolean default false,
  max_players integer,                          -- open-anon only; null = unlimited until manual close
  status text not null default 'collecting',    -- 'collecting' | 'closed'
  result_json jsonb,                            -- populated when status = 'closed'
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Players in a session
create table session_players (
  id uuid default gen_random_uuid() primary key,
  session_id text references sessions(id) on delete cascade not null,
  name text not null,
  email text,
  preferences jsonb not null default '[]',
  bans jsonb not null default '[]',
  locked boolean default false,
  no_preference boolean default false,
  verified boolean default false,               -- true after OTP confirmed (verified mode only)
  submitted_at timestamptz,
  joined_at timestamptz default now(),
  unique (session_id, name)
);

-- Per-player tokens for verified sessions
create table player_tokens (
  id uuid default gen_random_uuid() primary key,
  session_id text references sessions(id) on delete cascade not null,
  player_name text not null,
  email text not null,
  token text not null unique,
  created_at timestamptz default now()
);

-- OTP codes for verified-mode player authentication
create table otps (
  id uuid default gen_random_uuid() primary key,
  token text not null,
  otp_hash text not null,                       -- SHA-256 hex; plaintext never stored
  expires_at timestamptz not null,
  verified_at timestamptz,
  created_at timestamptz default now()
);

-- Per-organizer faction presets
create table presets (
  id uuid default gen_random_uuid() primary key,
  organizer_id uuid references auth.users(id) not null,
  name text not null,
  factions jsonb not null default '[]',
  created_at timestamptz default now(),
  unique (organizer_id, name)
);

-- RLS: sessions
alter table sessions enable row level security;
create policy "organizer full access" on sessions
  using (organizer_id = auth.uid())
  with check (organizer_id = auth.uid());
create policy "anon select by id" on sessions for select using (true);

-- RLS: session_players
alter table session_players enable row level security;
create policy "organizer full access" on session_players
  using (session_id in (select id from sessions where organizer_id = auth.uid()));
create policy "anon insert" on session_players for insert with check (true);
create policy "anon select" on session_players for select using (true);
create policy "anon update" on session_players for update using (true);

-- RLS: player_tokens
alter table player_tokens enable row level security;
create policy "anon select" on player_tokens for select using (true);
create policy "organizer insert" on player_tokens for insert
  with check (session_id in (select id from sessions where organizer_id = auth.uid()));

-- RLS: otps — no direct client access, only via verify_otp RPC
alter table otps enable row level security;

-- RLS: presets
alter table presets enable row level security;
create policy "organizer full access" on presets
  using (organizer_id = auth.uid())
  with check (organizer_id = auth.uid());

-- verify_otp: atomic SECURITY DEFINER function to avoid client-side OTP table access
create or replace function verify_otp(p_token text, p_otp text)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_hash text;
  rec record;
begin
  select encode(digest(p_otp, 'sha256'), 'hex') into v_hash;

  select * into rec
  from otps
  where token = p_token
    and otp_hash = v_hash
    and expires_at > now()
    and verified_at is null;

  if not found then
    return jsonb_build_object('success', false, 'error', 'Invalid or expired code');
  end if;

  update otps set verified_at = now() where id = rec.id;

  update session_players sp
  set verified = true
  from player_tokens pt
  where pt.token = p_token
    and sp.session_id = pt.session_id
    and sp.name = pt.player_name;

  return jsonb_build_object('success', true);
end;
$$;
