-- Owner: recoil is applied automatically, so a player may report damage to their own Pokémon in the battle (never heal it here).
create or replace function public.encounter_damage(_encounter uuid, _target uuid, _amount int, _note text default null) returns int
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	p public.campaign_pokemon;
	_dm boolean := companion.is_dm(e.campaign_id);
	_hp int;
	_name text;
	_ko boolean;
	_back boolean;
begin
	if e.status <> 'active' then raise exception 'This battle is over.' using errcode = 'P0001'; end if;
	select * into p from public.campaign_pokemon where id = _target for update;
	if not found then raise exception 'No such Pokémon.' using errcode = 'P0002'; end if;
	-- Players may only hit enemies in this encounter.
	if not _dm and not (coalesce(p.encounter_id = e.id, false) or coalesce(p.trainer_id = e.npc_trainer_id, false)
		or (p.trainer_id = any (e.participants) and companion.owns_trainer(p.trainer_id))) then
		raise exception 'You can only report damage against your opponents.' using errcode = '42501';
	end if;
	if not _dm and _amount < 0 then raise exception 'Only the DM can heal opponents.' using errcode = '42501'; end if;
	_hp := greatest(0, least(p.hp_max, p.hp_current - _amount));
	_ko := _hp = 0 and p.hp_current > 0;
	_back := _hp > 0 and p.hp_current = 0 and p.trainer_id is null and p.encounter_id = e.id
		and not e.fled @> to_jsonb(array[_target::text])
		and not exists (select 1 from jsonb_array_elements(e.initiative) x where x ->> 'pokemonId' = _target::text);
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_pokemon set hp_current = _hp where id = _target;
	perform set_config('companion.bypass_guard', 'off', true);
	_name := coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')));
	update public.campaign_encounters set
		log = log || to_jsonb(coalesce(_note || ' ', '') || case when _amount >= 0 then format('%s took %s damage.', _name, _amount) else format('%s recovered %s HP.', _name, -_amount) end)
			|| case when _ko then to_jsonb(format('%s fainted!', _name)) else '[]'::jsonb end,
		defeated = case when _hp = 0 and (coalesce(p.encounter_id = e.id, false) or coalesce(p.trainer_id = e.npc_trainer_id, false)) and not defeated @> to_jsonb(array[_target::text])
			then defeated || to_jsonb(_target::text)
			when _back then defeated - _target::text else defeated end,
		initiative = case
			when _ko then (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from jsonb_array_elements(initiative) with ordinality t(x, ord)
				where jsonb_typeof(x) = 'object' and x ->> 'pokemonId' <> _target::text)
			when _back then initiative || jsonb_build_object('pokemonId', _target, 'trainerId', null, 'side', 'enemy', 'total', null)
			else initiative end,
		active = case when _ko then coalesce((
			select jsonb_object_agg(k, (select coalesce(jsonb_agg(to_jsonb(y) order by o), '[]'::jsonb) from jsonb_array_elements_text(v) with ordinality z(y, o) where y <> _target::text))
			from jsonb_each(active) j(k, v)), '{}'::jsonb)
			else active end
	where id = _encounter;
	return _hp;
end
$$;
