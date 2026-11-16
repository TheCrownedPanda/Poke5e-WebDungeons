-- Owner: "generate images/maps, even if just tiles, for the regions we make" — every town and route gets its own
-- generated tile map (built by the DM's app from the region; see src/lib/campaign/region/area.ts). Replaces the
-- picture-based areas from 20261116150000: inside an area a trainer walks tile by tile (ax, ay = tile), and walking
-- off an exit takes them into the next town / route, like a game's local maps.
create table public.campaign_region_areas (
	region_id uuid not null references public.campaign_regions (id) on delete cascade,
	zone_id text not null,
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	kind text not null check (kind in ('town', 'route')),
	name text not null,
	width int not null check (width between 8 and 200),
	height int not null check (height between 8 and 200),
	tiles text not null,
	exits jsonb not null default '[]'::jsonb,
	spawn jsonb not null,
	wild boolean not null default false,
	primary key (region_id, zone_id),
	check (length(tiles) = width * height)
);
create index on public.campaign_region_areas (campaign_id);
alter table public.campaign_region_areas enable row level security;
create policy "areas member read" on public.campaign_region_areas for select to authenticated using (companion.is_member(campaign_id));
create policy "areas dm write" on public.campaign_region_areas for all to authenticated
	using (companion.is_dm(campaign_id)) with check (companion.is_dm(campaign_id));

-- positions inside an area are whole tiles now
alter table public.campaign_world_positions alter column ax drop default, alter column ay drop default;
alter table public.campaign_world_positions alter column ax type int using 0, alter column ay type int using 0;
alter table public.campaign_world_positions alter column ax set default 0, alter column ay set default 0;
update public.campaign_world_positions set area_id = null;
drop function if exists public.world_area_move(uuid, real, real, text);

create or replace function companion.area_tile(a public.campaign_region_areas, _x int, _y int) returns text
language sql immutable set search_path = '' as $$
	select case when _x < 0 or _y < 0 or _x >= a.width or _y >= a.height then null else substr(a.tiles, _y * a.width + _x + 1, 1) end
$$;

-- On the region map, where a zone is (for the DM's overview when someone travels between areas)
create or replace function companion.zone_point(r public.campaign_regions, _zone text) returns int[]
language sql stable set search_path = '' as $$
	select coalesce(
		(select array[(t ->> 'x')::int + (t ->> 'w')::int / 2, (t ->> 'y')::int + (t ->> 'h')::int - 1]
			from jsonb_array_elements(coalesce(r.meta -> 'towns', '[]'::jsonb)) t where t ->> 'id' = _zone),
		(select array[(rt -> 'path' -> (jsonb_array_length(rt -> 'path') / 2) ->> 0)::int, (rt -> 'path' -> (jsonb_array_length(rt -> 'path') / 2) ->> 1)::int]
			from jsonb_array_elements(coalesce(r.meta -> 'routes', '[]'::jsonb)) rt where rt ->> 'id' = _zone))
$$;

-- Walk into a town / route's area from the region map (you must be standing there).
create or replace function public.world_enter_area(_trainer uuid, _area text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	r public.campaign_regions;
	a public.campaign_region_areas;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer for update;
	if not found or not (companion.owns_trainer(_trainer) or companion.is_dm(p.campaign_id)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re in a battle!' using errcode = 'P0001'; end if;
	select * into r from public.campaign_regions where id = p.region_id;
	select * into a from public.campaign_region_areas where region_id = r.id and zone_id = _area;
	if not found then raise exception 'There''s no map for that place yet.' using errcode = 'P0001'; end if;
	if not companion.world_in_zone(r, _area, p.x, p.y) then raise exception 'You''re not there.' using errcode = 'P0001'; end if;
	update public.campaign_world_positions set area_id = _area, ax = (a.spawn ->> 'x')::int, ay = (a.spawn ->> 'y')::int, facing = 'down', updated_at = now()
	where trainer_id = _trainer returning * into p;
	return to_jsonb(p);
end
$$;

-- One step inside an area onto a walkable tile. Returns the tile.
create or replace function public.world_area_step(_trainer uuid, _x int, _y int, _facing text) returns text
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	a public.campaign_region_areas;
	_tile text;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer for update;
	if not found or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if p.area_id is null then raise exception 'You''re on the region map.' using errcode = 'P0001'; end if;
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re in a battle!' using errcode = 'P0001'; end if;
	if abs(_x - p.ax) + abs(_y - p.ay) <> 1 then raise exception 'One step at a time.' using errcode = '22023'; end if;
	select * into a from public.campaign_region_areas where region_id = p.region_id and zone_id = p.area_id;
	_tile := companion.area_tile(a, _x, _y);
	if _tile is null or position(_tile in 'SGTKPBROIDQ') = 0 then raise exception 'Blocked.' using errcode = 'P0001'; end if;
	update public.campaign_world_positions set ax = _x, ay = _y,
		facing = case when _facing in ('up', 'down', 'left', 'right') then _facing else facing end, updated_at = now()
	where trainer_id = _trainer;
	return _tile;
end
$$;

-- Walk off an exit into the next town / route (you must be standing on that exit).
create or replace function public.world_area_travel(_trainer uuid, _to text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	r public.campaign_regions;
	a public.campaign_region_areas;
	b public.campaign_region_areas;
	_exit jsonb;
	_arrive jsonb;
	_pt int[];
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer for update;
	if not found or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if p.area_id is null then raise exception 'You''re on the region map.' using errcode = 'P0001'; end if;
	if companion.world_in_battle(p.campaign_id, _trainer) then raise exception 'You''re in a battle!' using errcode = 'P0001'; end if;
	select * into a from public.campaign_region_areas where region_id = p.region_id and zone_id = p.area_id;
	select e into _exit from jsonb_array_elements(a.exits) e
	where e ->> 'to' = _to and abs((e ->> 'x')::int - p.ax) + abs((e ->> 'y')::int - p.ay) <= 1 limit 1;
	if _exit is null then raise exception 'That isn''t the way out.' using errcode = 'P0001'; end if;
	select * into b from public.campaign_region_areas where region_id = p.region_id and zone_id = _to;
	if not found then raise exception 'There''s no map for that place yet.' using errcode = 'P0001'; end if;
	select e -> 'arrive' into _arrive from jsonb_array_elements(b.exits) e where e ->> 'to' = a.zone_id limit 1;
	_arrive := coalesce(_arrive, b.spawn);
	select * into r from public.campaign_regions where id = p.region_id;
	_pt := companion.zone_point(r, _to);
	update public.campaign_world_positions set area_id = _to, ax = (_arrive ->> 'x')::int, ay = (_arrive ->> 'y')::int,
		x = coalesce(_pt[1], x), y = coalesce(_pt[2], y), updated_at = now()
	where trainer_id = _trainer returning * into p;
	return to_jsonb(p);
end
$$;

-- Wild encounters: on the region map in tall grass / caves / swamp, or on those tiles inside a wild (route) area.
create or replace function public.world_wild_encounter(_trainer uuid, _pokemon jsonb, _title text, _biome text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_world_positions;
	r public.campaign_regions;
	a public.campaign_region_areas;
	_id uuid;
	_level int := (_pokemon ->> 'level')::int;
begin
	select * into p from public.campaign_world_positions where trainer_id = _trainer;
	if not found or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	select * into r from public.campaign_regions where id = p.region_id;
	if p.area_id is not null then
		select * into a from public.campaign_region_areas where region_id = p.region_id and zone_id = p.area_id;
		if not coalesce(a.wild, false) or position(coalesce(companion.area_tile(a, p.ax, p.ay), '?') in 'TKQ') = 0 then
			raise exception 'Nothing can jump out here.' using errcode = 'P0001';
		end if;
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

alter table public.campaign_region_areas replica identity full;
alter publication supabase_realtime add table public.campaign_region_areas;

revoke execute on function public.world_area_step(uuid, int, int, text) from anon;
revoke execute on function public.world_area_travel(uuid, text) from anon;
