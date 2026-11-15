-- Owner bug reports (2026-11-15):
--  1. "After catching a Pokémon in the multiplayer fight it breaks and freezes the encounter."
--     Cause: set_initiative with an empty total (the DM's initiative box cleared, e.g. while the list reshuffled
--     after a catch) ran jsonb_set(x, '{total}', NULL), which returns NULL, so the whole entry became null and every
--     battle screen crashed on it. Fixed here, existing broken encounters are repaired, and a guard trigger strips
--     nulls and keeps the turn on the right Pokémon whenever one leaves the initiative order.
--  2. "When a Pokémon is KO'd it stays in the fight; it should be removed." A Pokémon that faints now leaves the
--     initiative order and its trainer's Pokémon-out list (players and the NPC trainer then choose who's next).

create or replace function public.set_initiative(_encounter uuid, _pokemon uuid, _total int) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_entry jsonb;
begin
	select x into _entry from jsonb_array_elements(e.initiative) x where x ->> 'pokemonId' = _pokemon::text;
	if _entry is null then raise exception 'That Pokémon is not in the initiative order.' using errcode = 'P0002'; end if;
	if not companion.is_dm(e.campaign_id) and not companion.owns_trainer((_entry ->> 'trainerId')::uuid) then
		raise exception 'Not your Pokémon.' using errcode = '42501';
	end if;
	if _total is not null and (_total < -10 or _total > 60) then raise exception 'That total looks off.' using errcode = '22023'; end if;
	update public.campaign_encounters set initiative = (
		select coalesce(jsonb_agg(case when x ->> 'pokemonId' = _pokemon::text then x || jsonb_build_object('total', _total) else x end order by ord), '[]'::jsonb)
		from jsonb_array_elements(initiative) with ordinality t(x, ord) where jsonb_typeof(x) = 'object'
	) where id = _encounter;
end
$$;

-- Initiative order as the battle screen shows it: highest total first, entries without a total last, ties by list order.
create or replace function companion.initiative_sorted(_init jsonb) returns text[]
language sql immutable set search_path = '' as $$
	select coalesce(array_agg(x ->> 'pokemonId' order by (x ->> 'total')::int desc nulls last, ord), '{}')
	from jsonb_array_elements(coalesce(_init, '[]'::jsonb)) with ordinality t(x, ord) where jsonb_typeof(x) = 'object'
$$;

-- Guard: no null entries; when Pokémon leave the order (caught, fled, fainted) the turn stays with whoever had it
-- (or passes to the next one if it was their entry that left), instead of jumping to someone else.
create or replace function companion.keep_turn() returns trigger
language plpgsql set search_path = '' as $$
declare
	_old text[];
	_new text[];
	_kept int := 0;
	_i int;
begin
	if jsonb_typeof(new.initiative) = 'array' and exists (select 1 from jsonb_array_elements(new.initiative) x where jsonb_typeof(x) <> 'object') then
		new.initiative := (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from jsonb_array_elements(new.initiative) with ordinality t(x, ord) where jsonb_typeof(x) = 'object');
	end if;
	if tg_op <> 'UPDATE' or new.initiative is not distinct from old.initiative or new.turn is distinct from old.turn or new.round = 0 then
		return new;
	end if;
	_old := companion.initiative_sorted(old.initiative);
	_new := companion.initiative_sorted(new.initiative);
	if cardinality(_new) >= cardinality(_old) then return new; end if;
	-- the current turn's new position = how many of the entries before it are still in the order
	for _i in 1 .. least(old.turn, cardinality(_old)) loop
		if _old[_i] = any (_new) then _kept := _kept + 1; end if;
	end loop;
	if _kept >= cardinality(_new) then
		new.turn := 0;
		if cardinality(_new) > 0 then new.round := new.round + 1; end if;
	else
		new.turn := _kept;
	end if;
	return new;
end
$$;

drop trigger if exists keep_turn on public.campaign_encounters;
create trigger keep_turn before insert or update of initiative, turn on public.campaign_encounters
	for each row execute function companion.keep_turn();

-- repair encounters that already have null entries (the turn was pointing into the broken list; keep it in range)
update public.campaign_encounters set
	initiative = (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from jsonb_array_elements(initiative) with ordinality t(x, ord) where jsonb_typeof(x) = 'object')
where exists (select 1 from jsonb_array_elements(initiative) x where jsonb_typeof(x) <> 'object');
update public.campaign_encounters set turn = 0 where turn >= greatest(1, jsonb_array_length(initiative));

-- Damage / healing. A Pokémon knocked out leaves the battle: out of the initiative order and its trainer's
-- Pokémon-out list (players then choose who to throw out next; the DM does the same for the NPC). A wild Pokémon
-- the DM heals back up from 0 rejoins the order (the DM enters its initiative again).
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
	if not _dm and not (coalesce(p.encounter_id = e.id, false) or coalesce(p.trainer_id = e.npc_trainer_id, false)) then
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
revoke execute on function public.encounter_damage(uuid, uuid, int, text) from anon;
