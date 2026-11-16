-- Overworld stage 3 (owner request 2026-11-16): players walk the DM's active region; tall grass, caves and swamp can
-- start a wild encounter from the route's zone, which opens as a live battle for that player.

-- Which region is "out" for players, and how often wild Pokémon appear (% chance per step on an encounter tile).
create table public.campaign_world_state (
	campaign_id uuid primary key references public.campaigns (id) on delete cascade,
	region_id uuid references public.campaign_regions (id) on delete set null,
	encounter_rate int not null default 10 check (encounter_rate between 0 and 100),
	updated_at timestamptz not null default now()
);
alter table public.campaign_world_state enable row level security;
create policy "world state member read" on public.campaign_world_state for select to authenticated using (companion.is_member(campaign_id));
create policy "world state dm write" on public.campaign_world_state for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

-- Where each trainer stands. Written only through world_enter / world_move (checked steps).
create table public.campaign_world_positions (
	trainer_id uuid primary key references public.campaign_trainers (id) on delete cascade,
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	region_id uuid not null references public.campaign_regions (id) on delete cascade,
	x int not null, y int not null,
	facing text not null default 'down' check (facing in ('up', 'down', 'left', 'right')),
	updated_at timestamptz not null default now()
);
create index on public.campaign_world_positions (campaign_id);
alter table public.campaign_world_positions enable row level security;
create policy "positions member read" on public.campaign_world_positions for select to authenticated using (companion.is_member(campaign_id));
create policy "positions dm write" on public.campaign_world_positions for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

alter table public.campaign_world_state replica identity full;
alter table public.campaign_world_positions replica identity full;
alter publication supabase_realtime add table public.campaign_world_state;
alter publication supabase_realtime add table public.campaign_world_positions;

create or replace function companion.world_tile(r public.campaign_regions, _x int, _y int) returns text
language sql immutable set search_path = '' as $$
	select case when _x < 0 or _y < 0 or _x >= r.width or _y >= r.height then null else substr(r.tiles, _y * r.width + _x + 1, 1) end
$$;

-- Put a trainer into the active region (at the home town if they aren't there yet). Returns their position.
create or replace function public.world_enter(_trainer uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	s public.campaign_world_state;
	r public.campaign_regions;
	p public.campaign_world_positions;
	_home jsonb;
begin
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or not (companion.owns_trainer(_trainer) or companion.is_dm(t.campaign_id)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	select * into s from public.campaign_world_state where campaign_id = t.campaign_id;
	if s.region_id is null then raise exception 'Your DM hasn''t opened a region yet.' using errcode = 'P0001'; end if;
	select * into r from public.campaign_regions where id = s.region_id;
	select * into p from public.campaign_world_positions where trainer_id = _trainer;
	if not found or p.region_id <> r.id then
		_home := r.meta -> 'towns' -> 0;
		insert into public.campaign_world_positions (trainer_id, campaign_id, region_id, x, y)
		values (_trainer, t.campaign_id, r.id,
			coalesce((_home ->> 'x')::int + (_home ->> 'w')::int / 2, r.width / 2),
			coalesce((_home ->> 'y')::int + (_home ->> 'h')::int - 1, r.height / 2))
		on conflict (trainer_id) do update set region_id = excluded.region_id, x = excluded.x, y = excluded.y, facing = 'down', updated_at = now()
		returning * into p;
	end if;
	return to_jsonb(p);
end
$$;

-- One step (4-way) onto a walkable tile. Not while in a live battle. Returns the tile stepped on.
create or replace function public.world_move(_trainer uuid, _x int, _y int, _facing text) returns text
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	r public.campaign_regions;
	_tile text;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer for update;
	if not found then raise exception 'Enter the region first.' using errcode = 'P0001'; end if;
	if not (companion.owns_trainer(_trainer) or companion.is_dm(p.campaign_id)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if exists (select 1 from public.campaign_encounters e where e.campaign_id = p.campaign_id and e.status = 'active' and _trainer = any (e.participants)) then
		raise exception 'You''re in a battle!' using errcode = 'P0001';
	end if;
	if abs(_x - p.x) + abs(_y - p.y) <> 1 then raise exception 'One step at a time.' using errcode = '22023'; end if;
	select * into r from public.campaign_regions where id = p.region_id;
	_tile := companion.world_tile(r, _x, _y);
	if _tile is null or position(_tile in 'SGTKPBROIDQ') = 0 then raise exception 'Blocked.' using errcode = 'P0001'; end if;
	update public.campaign_world_positions set x = _x, y = _y,
		facing = case when _facing in ('up', 'down', 'left', 'right') then _facing else facing end, updated_at = now()
	where trainer_id = _trainer;
	return _tile;
end
$$;

-- A wild Pokémon jumps out: the player's app rolls it from the route's zone; the server checks the trainer is standing
-- in tall grass / a cave / swamp and isn't already battling, then opens a live wild battle (the DM starts it).
create or replace function public.world_wild_encounter(_trainer uuid, _pokemon jsonb, _title text, _biome text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	r public.campaign_regions;
	_id uuid;
	_level int := (_pokemon ->> 'level')::int;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer;
	if not found or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	select * into r from public.campaign_regions where id = p.region_id;
	if position(coalesce(companion.world_tile(r, p.x, p.y), '?') in 'TKQ') = 0 then raise exception 'Nothing can jump out here.' using errcode = 'P0001'; end if;
	if exists (select 1 from public.campaign_encounters e where e.campaign_id = p.campaign_id and e.status = 'active' and _trainer = any (e.participants)) then
		raise exception 'You''re already in a battle!' using errcode = 'P0001';
	end if;
	if not exists (select 1 from public.game_species where id = _pokemon ->> 'species_id') then raise exception 'Unknown species.' using errcode = 'P0002'; end if;
	if _level is null or _level < 1 or _level > 20 then raise exception 'Bad level.' using errcode = '22023'; end if;
	insert into public.campaign_encounters (campaign_id, kind, title, status, biome, participants, created_by)
	values (p.campaign_id, 'wild', left(coalesce(nullif(trim(_title), ''), 'Wild encounter'), 80), 'active', nullif(_biome, ''), array[_trainer], auth.uid())
	returning id into _id;
	perform set_config('companion.bypass_guard', 'on', true);
	insert into public.campaign_pokemon (campaign_id, trainer_id, encounter_id, species_id, level, exp, hp_max, hp_current, attributes, nature,
		ability_id, shiny, moves, status, location, box, slot)
	values (p.campaign_id, null, _id, _pokemon ->> 'species_id', _level, 0, (_pokemon ->> 'hp_max')::int, (_pokemon ->> 'hp_max')::int,
		_pokemon -> 'attributes', _pokemon ->> 'nature', _pokemon ->> 'ability_id', coalesce((_pokemon ->> 'shiny')::boolean, false),
		coalesce(_pokemon -> 'moves', '[]'::jsonb), '{}', 'none', 0, 0);
	perform set_config('companion.bypass_guard', 'off', true);
	return _id;
end
$$;

revoke execute on function public.world_enter(uuid) from anon;
revoke execute on function public.world_move(uuid, int, int, text) from anon;
revoke execute on function public.world_wild_encounter(uuid, jsonb, text, text) from anon;
