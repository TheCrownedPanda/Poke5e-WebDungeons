-- Owner request 2026-11-16: the region map is the overview; each town / route is its own area — one of the DM's
-- map-gallery pictures — that players walk around freely, like a game's local maps.
-- Region meta gains  areas: { "<town or route id>": { "mapId": "<campaign_maps id>", "wild": bool } }.
-- A trainer inside an area has area_id set and a position (ax, ay) as fractions of the picture (0..1).
alter table public.campaign_world_positions add column if not exists area_id text;
alter table public.campaign_world_positions add column if not exists ax real not null default 0.5;
alter table public.campaign_world_positions add column if not exists ay real not null default 0.9;

-- Is (x, y) on the region map inside / next to that town or route?
create or replace function companion.world_in_zone(r public.campaign_regions, _zone text, _x int, _y int) returns boolean
language sql stable set search_path = '' as $$
	select exists (
		select 1 from jsonb_array_elements(coalesce(r.meta -> 'towns', '[]'::jsonb)) t
		where t ->> 'id' = _zone
			and _x between (t ->> 'x')::int - 1 and (t ->> 'x')::int + (t ->> 'w')::int
			and _y between (t ->> 'y')::int - 1 and (t ->> 'y')::int + (t ->> 'h')::int
	) or exists (
		select 1 from jsonb_array_elements(coalesce(r.meta -> 'routes', '[]'::jsonb)) rt, jsonb_array_elements(rt -> 'path') pt
		where rt ->> 'id' = _zone and abs((pt ->> 0)::int - _x) + abs((pt ->> 1)::int - _y) <= 5
	)
$$;

create or replace function companion.world_in_battle(_campaign uuid, _trainer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select exists (select 1 from public.campaign_encounters e where e.campaign_id = _campaign and e.status = 'active' and _trainer = any (e.participants))
$$;

-- Walk into a town / route's area (it must have a picture, and you must be standing there on the region map).
create or replace function public.world_enter_area(_trainer uuid, _area text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	r public.campaign_regions;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer for update;
	if not found or not (companion.owns_trainer(_trainer) or companion.is_dm(p.campaign_id)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re in a battle!' using errcode = 'P0001'; end if;
	select * into r from public.campaign_regions where id = p.region_id;
	if nullif(r.meta -> 'areas' -> _area ->> 'mapId', '') is null then raise exception 'There''s no map for that place yet.' using errcode = 'P0001'; end if;
	if not companion.world_in_zone(r, _area, p.x, p.y) then raise exception 'You''re not there.' using errcode = 'P0001'; end if;
	update public.campaign_world_positions set area_id = _area, ax = 0.5, ay = 0.92, facing = 'up', updated_at = now()
	where trainer_id = _trainer returning * into p;
	return to_jsonb(p);
end
$$;

-- Move inside an area (fractions of the picture; small moves only, so nobody teleports).
create or replace function public.world_area_move(_trainer uuid, _ax real, _ay real, _facing text) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.campaign_world_positions;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer for update;
	if not found or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if p.area_id is null then raise exception 'You''re on the region map.' using errcode = 'P0001'; end if;
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re in a battle!' using errcode = 'P0001'; end if;
	if abs(_ax - p.ax) + abs(_ay - p.ay) > 0.3 then raise exception 'Too far in one move.' using errcode = '22023'; end if;
	update public.campaign_world_positions set ax = greatest(0, least(1, _ax)), ay = greatest(0, least(1, _ay)),
		facing = case when _facing in ('up', 'down', 'left', 'right') then _facing else facing end, updated_at = now()
	where trainer_id = _trainer;
end
$$;

-- Back out to the region map (where you came in).
create or replace function public.world_leave_area(_trainer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.campaign_world_positions;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer;
	if not found or not (companion.owns_trainer(_trainer) or companion.is_dm(p.campaign_id)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	update public.campaign_world_positions set area_id = null, updated_at = now() where trainer_id = _trainer;
end
$$;

-- Region-map steps aren't allowed while inside an area.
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
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re in a battle!' using errcode = 'P0001'; end if;
	if p.area_id is not null then raise exception 'Leave this area first.' using errcode = 'P0001'; end if;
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

-- Wild encounters: on the region map in tall grass / caves / swamp (as before), or anywhere inside a route area the
-- DM marked as wild.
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
	if p.area_id is not null then
		if not coalesce((r.meta -> 'areas' -> p.area_id ->> 'wild')::boolean, false) then raise exception 'Nothing can jump out here.' using errcode = 'P0001'; end if;
	elsif position(coalesce(companion.world_tile(r, p.x, p.y), '?') in 'TKQ') = 0 then
		raise exception 'Nothing can jump out here.' using errcode = 'P0001';
	end if;
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re already in a battle!' using errcode = 'P0001'; end if;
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

revoke execute on function public.world_enter_area(uuid, text) from anon;
revoke execute on function public.world_area_move(uuid, real, real, text) from anon;
revoke execute on function public.world_leave_area(uuid) from anon;
