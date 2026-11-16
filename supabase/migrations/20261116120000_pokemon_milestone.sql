-- Owner request: the DM's milestone switch also unlocks Pokémon level-ups. While it is on, players may level their
-- Pokémon without the EXP requirement, up to the campaign setting pokemonMilestoneLevel (the DM sets it next to the
-- trainer cap). Without that setting, Pokémon level by EXP as before. Every other level-up rule still applies.
create or replace function companion.pokemon_milestone_cap(_campaign uuid) returns int
language sql stable security definer set search_path = '' as $$
	select case when c.settings ->> 'trainerLeveling' = 'milestone' and coalesce((c.settings ->> 'milestoneUnlocked')::boolean, false)
		then least(20, (c.settings ->> 'pokemonMilestoneLevel')::int) end
	from public.campaigns c where c.id = _campaign
$$;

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
		if p.exp < companion.exp_needed(_new_level) and not coalesce(_new_level <= companion.pokemon_milestone_cap(p.campaign_id), false) then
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
