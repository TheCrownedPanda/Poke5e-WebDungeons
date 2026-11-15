-- Owner request: the DM can see and change the catch DC for each wild Pokémon in an encounter.
-- dc_overrides: { "<pokemonId>": dc }. Without an override the Poke5e 2024 formula is used.
alter table public.campaign_encounters add column dc_overrides jsonb not null default '{}'::jsonb;

create or replace function companion.catch_dc(p public.campaign_pokemon) returns int
language sql stable security definer set search_path = '' as $$
	select 10 + p.level + floor(coalesce((select sr from public.game_species where id = p.species_id), 0))::int
		- 5 * (((p.hp_current::numeric / greatest(1, p.hp_max)) < 0.5)::int + ((p.hp_current::numeric / greatest(1, p.hp_max)) < 0.1)::int)
$$;

-- DM: set (or clear with null) the DC for one Pokémon in an encounter.
create or replace function public.set_catch_dc(_encounter uuid, _pokemon uuid, _dc int) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.campaign_encounters := companion.encounter_access(_encounter);
begin
	if not companion.is_dm(e.campaign_id) then raise exception 'Only the DM can change catch DCs.' using errcode = '42501'; end if;
	update public.campaign_encounters set dc_overrides = case when _dc is null then dc_overrides - _pokemon::text
		else dc_overrides || jsonb_build_object(_pokemon::text, _dc) end
	where id = _encounter;
end
$$;

create or replace function public.attempt_capture(_encounter uuid, _trainer uuid, _target uuid, _ball text, _roll int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	p public.campaign_pokemon;
	_dc int;
	_qty int;
	_box int;
	_boxsize int;
	_in_party int;
	_where text;
	_name text;
	_ball_name text := initcap(replace(_ball, '-', ' '));
	_thrower text;
begin
	if e.status <> 'active' then raise exception 'This battle is over.' using errcode = 'P0001'; end if;
	if not (companion.is_dm(e.campaign_id) or companion.owns_trainer(_trainer)) or not (_trainer = any (e.participants)) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	select * into p from public.campaign_pokemon where id = _target for update;
	if not found or p.encounter_id is distinct from e.id or p.trainer_id is not null then
		raise exception 'Only wild Pokémon can be caught.' using errcode = 'P0001';
	end if;
	select quantity into _qty from public.campaign_inventory where trainer_id = _trainer and item_id = _ball for update;
	if coalesce(_qty, 0) < 1 then raise exception 'You have no %.', _ball_name using errcode = 'P0001'; end if;

	perform set_config('companion.bypass_guard', 'on', true);
	if _qty = 1 then delete from public.campaign_inventory where trainer_id = _trainer and item_id = _ball;
	else update public.campaign_inventory set quantity = quantity - 1 where trainer_id = _trainer and item_id = _ball; end if;

	_dc := coalesce((e.dc_overrides ->> _target::text)::int, companion.catch_dc(p));
	_name := coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')));
	select name into _thrower from public.campaign_trainers where id = _trainer;

	if _roll < _dc then
		update public.campaign_encounters set log = log || to_jsonb(format('%s threw a %s… %s broke free! (%s vs DC %s)', _thrower, _ball_name, _name, _roll, _dc))
		where id = _encounter;
		perform set_config('companion.bypass_guard', 'off', true);
		return jsonb_build_object('caught', false, 'dc', _dc);
	end if;

	select count(*) into _in_party from public.campaign_pokemon where trainer_id = _trainer and location = 'party';
	if _in_party < companion.party_limit(_trainer) then
		update public.campaign_pokemon set trainer_id = _trainer, location = 'party', box = 0, slot = _in_party where id = _target;
		_where := 'party';
	else
		select coalesce((c.settings ->> 'boxSize')::int, 30) into _boxsize from public.campaigns c where c.id = e.campaign_id;
		select b into _box from generate_series(0, 200) b
		where (select count(*) from public.campaign_pokemon q where q.trainer_id = _trainer and q.location = 'box' and q.box = b) < _boxsize
		order by b limit 1;
		update public.campaign_pokemon set trainer_id = _trainer, location = 'box', box = _box,
			slot = (select count(*) from public.campaign_pokemon q where q.trainer_id = _trainer and q.location = 'box' and q.box = _box)
		where id = _target;
		update public.campaign_trainers set box_names = box_names || array(
			select 'Box ' || g from generate_series(array_length(box_names, 1) + 1, _box + 1) g
		) where id = _trainer and array_length(box_names, 1) < _box + 1;
		_where := 'Box ' || (_box + 1);
	end if;
	update public.campaign_trainers t set pokedex = jsonb_set(coalesce(t.pokedex, '{}'::jsonb), '{caught}',
		(select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(t.pokedex -> 'caught', '[]'::jsonb)) x union select p.species_id) s))
	where t.id = _trainer;
	perform companion.add_seen(_trainer, array[p.species_id]);
	update public.campaign_encounters set
		caught = caught || jsonb_build_object('pokemonId', _target, 'trainerId', _trainer),
		initiative = (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from jsonb_array_elements(initiative) with ordinality t(x, ord) where x ->> 'pokemonId' <> _target::text),
		log = log || to_jsonb(format('Gotcha! %s was caught by %s! (%s vs DC %s)', _name, _thrower, _roll, _dc))
	where id = _encounter;
	perform set_config('companion.bypass_guard', 'off', true);
	return jsonb_build_object('caught', true, 'dc', _dc, 'placed', _where);
end
$$;

-- Players see the DC only if the DM reveals it; the DM always does. Adds "catchDc" to each wild enemy in the view.
create or replace function public.encounter_catch_dcs(_encounter uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare e public.campaign_encounters := companion.encounter_access(_encounter);
begin
	if not (companion.is_dm(e.campaign_id) or coalesce((e.reveal ->> 'dc')::boolean, false)) then return '{}'::jsonb; end if;
	return coalesce((
		select jsonb_object_agg(p.id, jsonb_build_object('dc', coalesce((e.dc_overrides ->> p.id::text)::int, companion.catch_dc(p)),
			'auto', companion.catch_dc(p), 'override', e.dc_overrides ? p.id::text))
		from public.campaign_pokemon p where p.encounter_id = e.id and p.trainer_id is null
	), '{}'::jsonb);
end
$$;

revoke execute on function public.set_catch_dc(uuid, uuid, int) from anon;
revoke execute on function public.encounter_catch_dcs(uuid) from anon;
