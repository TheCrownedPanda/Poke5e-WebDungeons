-- Phase 5: level-up automation (Poke5e 2024 rules only, per the owner).
-- Species and evolution reference data are mirrored from static/data into the database by
-- `pnpm companion:sync-data`, so the server can check a player's level-up choices against the real rules.
-- The DM can still override anything (console edits, or calling these functions as DM skips the checks).

create table public.game_species (
	id text primary key,
	name text not null,
	type text[] not null,
	sr numeric not null,
	min_level int not null,
	hit_die int not null,          -- 6 for "d6"
	ac int not null,
	attributes jsonb not null,
	abilities jsonb not null,      -- [{ "id": "overgrow", "hidden": false }]
	moves jsonb not null           -- { "start": [...], "level2": [...], ..., "tm": [...], "egg": [...] }
);

create table public.game_evolutions (
	id text primary key,
	from_species text not null,
	to_species text not null,
	conditions jsonb not null,     -- [{ "type": "level", "value": 8 }, { "type": "item", "value": "Water Stone" }]
	asi int not null default 0
);
create index on public.game_evolutions (from_species);
create index on public.game_evolutions (to_species);

alter table public.game_species enable row level security;
alter table public.game_evolutions enable row level security;
create policy "species read" on public.game_species for select to anon, authenticated using (true);
create policy "evolutions read" on public.game_evolutions for select to anon, authenticated using (true);

-- Total XP needed to reach a level (Poke5e experience table, same as src/lib/poke5e/experience).
create or replace function companion.exp_needed(_level int) returns int
language sql immutable as $$
	select (array[0, 200, 800, 2000, 6000, 12000, 20000, 30000, 44000, 62000, 82000, 104000, 128000, 158000, 194000, 234000, 278000, 326000, 382000, 450000])[greatest(1, least(20, _level))]
$$;

-- Number of stages in a species' evolutionary line (Poke5e EvolutionForest.maxStage).
create or replace function companion.line_stages(_species text) returns int
language sql stable security definer set search_path = '' as $$
	with recursive up(id, depth) as (
		select _species, 0
		union all
		select e.from_species, up.depth + 1 from public.game_evolutions e join up on e.to_species = up.id where up.depth < 10
	), down(id, depth) as (
		select _species, 0
		union all
		select e.to_species, down.depth + 1 from public.game_evolutions e join down on e.from_species = down.id where down.depth < 10
	)
	select (select max(depth) from up) + (select max(depth) from down) + 1
$$;

-- ASI points at levels 4/8/12/16/20: 4 for a one-stage line, 3 for two stages, 2 for three or more.
create or replace function companion.asi_points(_species text) returns int
language sql stable as $$
	select case companion.line_stages(_species) when 1 then 4 when 2 then 3 else 2 end
$$;

create or replace function companion.learnable_at(_species text, _level int) returns text[]
language sql stable security definer set search_path = '' as $$
	select coalesce(array_agg(distinct m), '{}')
	from public.game_species s,
		jsonb_each(s.moves) as kv(k, v),
		jsonb_array_elements_text(case when jsonb_typeof(kv.v) = 'array' then kv.v else '[]'::jsonb end) as m
	where s.id = _species
		and (kv.k = 'start' or (kv.k ~ '^level[0-9]+$' and substring(kv.k from 6)::int <= _level))
$$;

-- Lets checked functions update protected columns; the guard triggers honour it for this transaction only.
create or replace function companion.guard_trainer_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	new.updated_at := now();
	if companion.is_dm(old.campaign_id) or auth.uid() is null or current_setting('companion.bypass_guard', true) = 'on' then
		return new;
	end if;
	if new.campaign_id is distinct from old.campaign_id
		or new.owner_id is distinct from old.owner_id
		or new.level is distinct from old.level
		or new.exp is distinct from old.exp
		or new.money is distinct from old.money
		or new.sheet is distinct from old.sheet
		or new.pokedex is distinct from old.pokedex
		or new.source_ref is distinct from old.source_ref then
		raise exception 'Only the DM can change that.' using errcode = '42501';
	end if;
	return new;
end
$$;

create or replace function companion.guard_pokemon_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	new.updated_at := now();
	if companion.is_dm(old.campaign_id) or auth.uid() is null or current_setting('companion.bypass_guard', true) = 'on' then
		return new;
	end if;
	if new.campaign_id is distinct from old.campaign_id
		or new.trainer_id is distinct from old.trainer_id
		or new.species_id is distinct from old.species_id
		or new.level is distinct from old.level
		or new.exp is distinct from old.exp
		or new.hp_max is distinct from old.hp_max
		or new.attributes is distinct from old.attributes
		or new.nature is distinct from old.nature
		or new.ability_id is distinct from old.ability_id
		or new.shiny is distinct from old.shiny
		or new.source_ref is distinct from old.source_ref
		or companion.move_ids(new.moves) is distinct from companion.move_ids(old.moves) then
		raise exception 'Only the DM can change that.' using errcode = '42501';
	end if;
	if new.hp_current > new.hp_max then
		raise exception 'HP cannot exceed max HP.' using errcode = '23514';
	end if;
	return new;
end
$$;

-- One level up for one Pokémon, with the player's choices. Players must have the XP and follow the 2024 rules:
--   * HP gain ≤ hit die max + CON mod, + CON-mod increase × previous levels (retroactive), + 2 × level when evolving
--   * ability-score points ≤ ASI points at 4/8/12/16/20 + the evolution's ASI points; scores ≤ 20 (22, or 30 for SR 15+, at 20)
--   * at most one move swapped (or added when under 4), and only for a move the (new) species learns at this level or lower
--   * evolving needs an evolution from the current species whose level condition is met; other conditions are trusted and logged
--   * ability keeps unless evolution removes it, then any non-hidden ability of the new form
create or replace function public.level_up_pokemon(
	_pokemon uuid, _species text, _hp_gain int, _attributes jsonb, _moves jsonb, _ability text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_pokemon;
	_dm boolean;
	_new_level int;
	_evolving boolean;
	_evo public.game_evolutions;
	_sp public.game_species;
	_con_old int;
	_con_new int;
	_max_gain int;
	_asi int := 0;
	_spent int := 0;
	_cap int := 20;
	_k text;
	_old_ids text[];
	_new_ids text[];
	_added text[];
	_removed text[];
begin
	select * into p from public.campaign_pokemon where id = _pokemon for update;
	if not found then raise exception 'No such Pokémon.' using errcode = 'P0002'; end if;
	_dm := companion.is_dm(p.campaign_id);
	if not (_dm or companion.owns_trainer(p.trainer_id)) then
		raise exception 'Not your Pokémon.' using errcode = '42501';
	end if;
	if p.level >= 20 then raise exception 'Already level 20.' using errcode = 'P0001'; end if;
	_new_level := p.level + 1;
	_evolving := _species is distinct from p.species_id;
	select * into _sp from public.game_species where id = _species;
	if not found then raise exception 'Unknown species %.', _species using errcode = 'P0002'; end if;

	if not _dm then
		if p.exp < companion.exp_needed(_new_level) then
			raise exception 'Needs % XP to reach level %.', companion.exp_needed(_new_level), _new_level using errcode = 'P0001';
		end if;

		if _evolving then
			select * into _evo from public.game_evolutions e
			where e.from_species = p.species_id and e.to_species = _species
				and not exists (
					select 1 from jsonb_array_elements(e.conditions) c
					where c ->> 'type' = 'level' and (c ->> 'value')::int > _new_level
				);
			if not found then
				raise exception '% cannot evolve into % at level %.', p.species_id, _species, _new_level using errcode = 'P0001';
			end if;
		end if;

		-- HP
		_con_old := floor(((p.attributes ->> 'con')::int - 10) / 2.0);
		_con_new := floor(((_attributes ->> 'con')::int - 10) / 2.0);
		_max_gain := _sp.hit_die + _con_new + greatest(0, _con_new - _con_old) * p.level
			+ case when _evolving then 2 * _new_level else 0 end;
		if _hp_gain < 1 or _hp_gain > _max_gain then
			raise exception 'HP gain must be between 1 and %.', _max_gain using errcode = 'P0001';
		end if;

		-- Ability scores
		if _new_level in (4, 8, 12, 16, 20) then _asi := companion.asi_points(_species); end if;
		if _evolving then _asi := _asi + coalesce(_evo.asi, 0); end if;
		if _new_level = 20 then _cap := case when _sp.sr >= 15 then 30 else 22 end; end if;
		foreach _k in array array['str', 'dex', 'con', 'int', 'wis', 'cha'] loop
			if (_attributes ->> _k) is null or (_attributes ->> _k)::int < (p.attributes ->> _k)::int then
				raise exception 'Ability scores cannot go down.' using errcode = 'P0001';
			end if;
			if (_attributes ->> _k)::int > greatest(_cap, (p.attributes ->> _k)::int) then
				raise exception '% cannot go above %.', upper(_k), _cap using errcode = 'P0001';
			end if;
			_spent := _spent + (_attributes ->> _k)::int - (p.attributes ->> _k)::int;
		end loop;
		if _spent > _asi then
			raise exception 'Only % ability score points available at this level.', _asi using errcode = 'P0001';
		end if;

		-- Moves
		_old_ids := companion.move_ids(p.moves);
		_new_ids := companion.move_ids(_moves);
		select coalesce(array_agg(x), '{}') into _added from unnest(_new_ids) x where not x = any (_old_ids);
		select coalesce(array_agg(x), '{}') into _removed from unnest(_old_ids) x where not x = any (_new_ids);
		if coalesce(array_length(_new_ids, 1), 0) > 4 then raise exception 'A Pokémon can know at most 4 moves.' using errcode = 'P0001'; end if;
		if coalesce(array_length(_added, 1), 0) > 1 or coalesce(array_length(_removed, 1), 0) > 1 then
			raise exception 'You can swap one move per level.' using errcode = 'P0001';
		end if;
		if coalesce(array_length(_added, 1), 0) = 1 and not (_added[1] = any (companion.learnable_at(_species, _new_level))) then
			raise exception '% can''t learn % at level %.', _sp.name, _added[1], _new_level using errcode = 'P0001';
		end if;

		-- Ability
		if not _evolving and _ability is distinct from p.ability_id then
			raise exception 'Abilities only change on evolution.' using errcode = 'P0001';
		end if;
		if _evolving then
			if exists (select 1 from jsonb_array_elements(_sp.abilities) a where a ->> 'id' = p.ability_id) then
				if _ability is distinct from p.ability_id then
					raise exception 'It keeps its ability after evolving.' using errcode = 'P0001';
				end if;
			elsif not exists (select 1 from jsonb_array_elements(_sp.abilities) a where a ->> 'id' = _ability and not (a ->> 'hidden')::boolean) then
				raise exception 'Pick one of %''s abilities.', _sp.name using errcode = 'P0001';
			end if;
		end if;
	end if;

	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_pokemon set
		species_id = _species,
		level = _new_level,
		hp_max = hp_max + _hp_gain,
		hp_current = least(hp_max + _hp_gain, hp_current + _hp_gain),
		attributes = _attributes,
		moves = _moves,
		ability_id = _ability
	where id = _pokemon;
	-- An evolution counts as seen and caught in the trainer's Pokédex.
	if _evolving and p.trainer_id is not null then
		update public.campaign_trainers t set pokedex = jsonb_build_object(
			'seen', (select jsonb_agg(distinct x) from jsonb_array_elements_text(coalesce(t.pokedex -> 'seen', '[]'::jsonb) || to_jsonb(_species)) x),
			'caught', (select jsonb_agg(distinct x) from jsonb_array_elements_text(coalesce(t.pokedex -> 'caught', '[]'::jsonb) || to_jsonb(_species)) x)
		) || (t.pokedex - 'seen' - 'caught')
		where t.id = p.trainer_id;
	end if;
	perform set_config('companion.bypass_guard', 'off', true);
end
$$;

-- Poke5e trainers don't level from XP. The rules give three methods (campaign setting "trainerLeveling"):
--   pokemon-levels (default): total levels of the trainer's X highest-level Pokémon, X = Pokéslots at their level
--   pokedex: number of Pokémon registered (caught) in their Pokédex
--   milestone: the DM levels trainers up at story beats
create or replace function companion.pokeslots(_level int) returns int
language sql immutable as $$ select least(6, 3 + _level / 5) $$;

create or replace function companion.trainer_level_target(_method text, _level int) returns int
language sql immutable as $$
	select case _method
		when 'pokedex' then (array[0, 8, 15, 25, 35, 45, 58, 75, 87, 100, 110, 122, 138, 154, 168, 178, 186, 192, 197, 200])[_level]
		else (array[0, 3, 6, 9, 12, 20, 24, 28, 32, 36, 50, 55, 60, 65, 70, 90, 96, 102, 108, 114])[_level]
	end
$$;

-- Progress toward the next trainer level under the campaign's method: { method, current, target, ready }.
create or replace function public.trainer_level_progress(_trainer uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	_method text;
	_current int;
begin
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or not (companion.is_dm(t.campaign_id) or t.owner_id = auth.uid() or companion.players_see_full(t.campaign_id)) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	select coalesce(c.settings ->> 'trainerLeveling', 'pokemon-levels') into _method from public.campaigns c where c.id = t.campaign_id;
	if _method = 'pokedex' then
		_current := jsonb_array_length(coalesce(t.pokedex -> 'caught', '[]'::jsonb));
	elsif _method = 'milestone' then
		_current := null;
	else
		select coalesce(sum(level), 0) into _current from (
			select p.level from public.campaign_pokemon p where p.trainer_id = _trainer
			order by p.level desc limit companion.pokeslots(t.level)
		) top;
	end if;
	return jsonb_build_object(
		'method', _method,
		'level', t.level,
		'current', _current,
		'target', case when t.level >= 20 or _method = 'milestone' then null else companion.trainer_level_target(_method, t.level + 1) end,
		'ready', t.level < 20 and _method <> 'milestone' and _current >= companion.trainer_level_target(_method, t.level + 1)
	);
end
$$;

create or replace function public.level_up_trainer(_trainer uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	_progress jsonb;
begin
	select * into t from public.campaign_trainers where id = _trainer for update;
	if not found or not (companion.is_dm(t.campaign_id) or t.owner_id = auth.uid()) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	if t.level >= 20 then raise exception 'Already level 20.' using errcode = 'P0001'; end if;
	if not companion.is_dm(t.campaign_id) then
		_progress := public.trainer_level_progress(_trainer);
		if _progress ->> 'method' = 'milestone' then
			raise exception 'Your DM levels trainers up at milestones.' using errcode = 'P0001';
		end if;
		if not (_progress ->> 'ready')::boolean then
			raise exception 'Not ready: % of % toward level %.', _progress ->> 'current', _progress ->> 'target', t.level + 1 using errcode = 'P0001';
		end if;
	end if;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_trainers set level = level + 1 where id = _trainer;
	perform set_config('companion.bypass_guard', 'off', true);
	return t.level + 1;
end
$$;

revoke execute on function public.level_up_pokemon(uuid, text, int, jsonb, jsonb, text) from anon;
revoke execute on function public.level_up_trainer(uuid) from anon;
revoke execute on function public.trainer_level_progress(uuid) from anon;
