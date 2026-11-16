-- Explore battles: a miss is logged as just the roll (no "took 0 damage"), and an opposing trainer sends out their
-- next Pokémon by themselves when one faints (there is no DM to do it).
create or replace function public.encounter_damage(_encounter uuid, _target uuid, _amount int, _note text default null) returns int
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	p public.campaign_pokemon;
	_dm boolean := companion.is_dm(e.campaign_id);
	_auto boolean := coalesce(current_setting('companion.auto_act', true), 'off') = 'on';
	_hp int;
	_name text;
	_ko boolean;
	_back boolean;
	_next record;
begin
	if e.status <> 'active' then raise exception 'This battle is over.' using errcode = 'P0001'; end if;
	select * into p from public.campaign_pokemon where id = _target for update;
	if not found then raise exception 'No such Pokémon.' using errcode = 'P0002'; end if;
	if not _dm and not _auto and not (coalesce(p.encounter_id = e.id, false) or coalesce(p.trainer_id = e.npc_trainer_id, false)
		or (p.trainer_id = any (e.participants) and companion.owns_trainer(p.trainer_id))) then
		raise exception 'You can only report damage against your opponents.' using errcode = '42501';
	end if;
	if _auto and not (coalesce(p.encounter_id = e.id, false) or coalesce(p.trainer_id = e.npc_trainer_id, false) or p.trainer_id = any (e.participants)) then
		raise exception 'That Pokémon isn''t in this battle.' using errcode = '42501';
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
		log = log || case when _amount = 0 and _note is not null and e.expedition_id is not null then to_jsonb(_note) else to_jsonb(coalesce(_note || ' ', '') || case when _amount >= 0 then format('%s took %s damage.', _name, _amount) else format('%s recovered %s HP.', _name, -_amount) end) end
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
	-- Explore trainer battles: the trainer sends out their next Pokémon by themselves
	if _ko and e.expedition_id is not null and e.npc_trainer_id is not null and p.trainer_id = e.npc_trainer_id then
		select * into e from public.campaign_encounters where id = _encounter;
		select q.id, coalesce(q.nickname, initcap(replace(q.species_id, '-', ' '))) as nm into _next from public.campaign_pokemon q
		where q.trainer_id = e.npc_trainer_id and q.location = 'party' and q.hp_current > 0
			and not coalesce(e.active -> e.npc_trainer_id::text, '[]'::jsonb) @> to_jsonb(array[q.id::text])
		order by q.slot limit 1;
		if _next.id is not null then
			update public.campaign_encounters set
				active = active || jsonb_build_object(e.npc_trainer_id::text, coalesce(active -> e.npc_trainer_id::text, '[]'::jsonb) || to_jsonb(_next.id::text)),
				initiative = initiative || jsonb_build_object('pokemonId', _next.id, 'trainerId', e.npc_trainer_id, 'side', 'enemy', 'total', null),
				log = log || to_jsonb(format('%s sent out %s!', (select name from public.campaign_trainers where id = e.npc_trainer_id), _next.nm))
			where id = _encounter;
		end if;
	end if;
	return _hp;
end
$$;
