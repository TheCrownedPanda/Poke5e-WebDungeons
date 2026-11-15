-- Owner requests 2026-11-15 (night):
--  * Players can spectate other players' encounters (read-only).
--  * Players edit the quantities in their own bag at any time.
--  * Only the DM sees catch DCs (the "show players the DC" option is gone).
--  * A Pokémon's type stays hidden from a player during their first encounter with it: the encounter now counts as
--    "seen" when it ends (catching still registers right away).
--  * Action economy: each Pokémon has an action, a bonus action and a reaction per turn. Using a move/item spends the
--    matching one; when the Pokémon whose turn it is has nothing left, the turn moves on by itself.

-- ---------------------------------------------------------------- spectating
-- Watching (reading) a launched encounter: the DM or any member of the campaign. Acting still needs encounter_access.
create or replace function companion.encounter_watch(_encounter uuid) returns public.campaign_encounters
language plpgsql stable security definer set search_path = '' as $$
declare e public.campaign_encounters;
begin
	select * into e from public.campaign_encounters where id = _encounter;
	if not found then raise exception 'No such encounter.' using errcode = 'P0002'; end if;
	if not (companion.is_dm(e.campaign_id) or (e.status <> 'draft' and companion.is_member(e.campaign_id))) then
		raise exception 'You are not in this campaign.' using errcode = '42501';
	end if;
	return e;
end
$$;

drop policy if exists "encounters participant read" on public.campaign_encounters;
create policy "encounters member read" on public.campaign_encounters for select to authenticated
	using (status <> 'draft' and companion.is_member(campaign_id));

-- Same view as before (20261115110000_send_out.sql) plus the action economy, readable by spectators.
create or replace function public.encounter_view(_encounter uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_watch(_encounter);
	_dm boolean := companion.is_dm(e.campaign_id);
	_hp boolean := _dm or coalesce((e.reveal ->> 'hp')::boolean, true);
	_lv boolean := _dm or coalesce((e.reveal ->> 'level')::boolean, true);
	_mv boolean := _dm or coalesce((e.reveal ->> 'moves')::boolean, false);
begin
	return jsonb_build_object(
		'encounter', to_jsonb(e) - 'config' - 'dc_overrides',
		'npcName', (select name from public.campaign_trainers where id = e.npc_trainer_id),
		'npcAvatar', (select sheet ->> 'avatar' from public.campaign_trainers where id = e.npc_trainer_id),
		'enemies', coalesce((
			select jsonb_agg(jsonb_build_object(
				'id', p.id, 'speciesId', p.species_id, 'nickname', p.nickname, 'shiny', p.shiny, 'status', p.status,
				'trainerId', p.trainer_id, 'level', case when _lv then p.level end,
				'hp', case when _hp then jsonb_build_object('current', p.hp_current, 'max', p.hp_max)
					else jsonb_build_object('fainted', p.hp_current = 0) end,
				'moves', case when _mv then p.moves end,
				'dex', case when _dm then (p.attributes ->> 'dex')::int end,
				'attributes', case when _dm then p.attributes end,
				'fled', e.fled @> to_jsonb(array[p.id::text]),
				'caught', e.caught @> jsonb_build_array(jsonb_build_object('pokemonId', p.id::text, 'trainerId', p.trainer_id::text))
			) order by p.slot)
			from public.campaign_pokemon p
			where (p.encounter_id = e.id and p.trainer_id is null) or (e.npc_trainer_id is not null and p.trainer_id = e.npc_trainer_id and p.location = 'party')
		), '[]'::jsonb),
		'allies', coalesce((
			select jsonb_agg(jsonb_build_object(
				'trainerId', t.id, 'trainerName', t.name, 'ownerId', t.owner_id,
				'sendOut', companion.send_out_limit(e, t.id),
				'available', (select count(*) from public.campaign_pokemon p where p.trainer_id = t.id and p.location = 'party' and p.hp_current > 0
					and not coalesce(e.active -> t.id::text, '[]'::jsonb) @> to_jsonb(array[p.id::text])),
				'active', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'speciesId', p.species_id, 'nickname', p.nickname, 'shiny', p.shiny,
					'level', p.level, 'hp', jsonb_build_object('current', p.hp_current, 'max', p.hp_max), 'dex', (p.attributes ->> 'dex')::int) order by x.ord)
					from jsonb_array_elements_text(coalesce(e.active -> t.id::text, '[]'::jsonb)) with ordinality x(id, ord)
					join public.campaign_pokemon p on p.id = x.id::uuid), '[]'::jsonb)
			))
			from public.campaign_trainers t where t.id = any (e.participants)
		), '[]'::jsonb)
	);
end
$$;

-- ---------------------------------------------------------------- catch DCs: DM only
create or replace function public.encounter_catch_dcs(_encounter uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare e public.campaign_encounters := companion.encounter_watch(_encounter);
begin
	if not companion.is_dm(e.campaign_id) then return '{}'::jsonb; end if;
	return coalesce((
		select jsonb_object_agg(p.id, jsonb_build_object('dc', coalesce((e.dc_overrides ->> p.id::text)::int, companion.catch_dc(p)),
			'auto', companion.catch_dc(p), 'override', e.dc_overrides ? p.id::text))
		from public.campaign_pokemon p where p.encounter_id = e.id and p.trainer_id is null
	), '{}'::jsonb);
end
$$;
update public.campaign_encounters set reveal = reveal - 'dc' where reveal ? 'dc';

-- ---------------------------------------------------------------- bag quantities
-- A player sets how many of an item their own trainer carries (0 removes it); the DM can do it for anyone.
create or replace function public.set_item_quantity(_trainer uuid, _item text, _quantity int) returns void
language plpgsql security definer set search_path = '' as $$
declare _campaign uuid;
begin
	select campaign_id into _campaign from public.campaign_trainers where id = _trainer;
	if not found or not (companion.owns_trainer(_trainer) or companion.is_dm(_campaign)) then
		raise exception 'Not your bag.' using errcode = '42501';
	end if;
	if _quantity < 0 or _quantity > 999 then raise exception 'Quantity must be 0–999.' using errcode = '22023'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	if _quantity = 0 then
		delete from public.campaign_inventory where trainer_id = _trainer and item_id = _item;
	else
		insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_trainer, _item, _quantity)
		on conflict (trainer_id, item_id) do update set quantity = excluded.quantity;
	end if;
	perform set_config('companion.bypass_guard', 'off', true);
end
$$;

-- ---------------------------------------------------------------- seen after the first encounter
create or replace function companion.mark_encounter_seen(_encounter uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_species text[];
	_t uuid;
begin
	select * into e from public.campaign_encounters where id = _encounter;
	if not found or e.status <> 'ended' then return; end if;
	select coalesce(array_agg(distinct p.species_id), '{}') into _species from public.campaign_pokemon p
	where p.encounter_id = e.id or (e.npc_trainer_id is not null and p.trainer_id = e.npc_trainer_id and p.location = 'party');
	foreach _t in array e.participants loop perform companion.add_seen(_t, _species); end loop;
end
$$;

-- ---------------------------------------------------------------- action economy
-- economy: { "<pokemonId>": ["action", "bonus", "reaction"] } = what that Pokémon has used since its turn began.
alter table public.campaign_encounters add column if not exists economy jsonb not null default '{}'::jsonb;

-- keep_turn (20261116090000) also refreshes the economy of whoever's turn begins.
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
	if tg_op = 'UPDATE' and new.initiative is distinct from old.initiative and new.turn is not distinct from old.turn and new.round > 0 then
		_old := companion.initiative_sorted(old.initiative);
		_new := companion.initiative_sorted(new.initiative);
		if cardinality(_new) < cardinality(_old) then
			for _i in 1 .. least(old.turn, cardinality(_old)) loop
				if _old[_i] = any (_new) then _kept := _kept + 1; end if;
			end loop;
			if _kept >= cardinality(_new) then
				new.turn := 0;
				if cardinality(_new) > 0 then new.round := new.round + 1; end if;
			else
				new.turn := _kept;
			end if;
		end if;
	end if;
	if tg_op = 'UPDATE' and (new.turn is distinct from old.turn or new.round is distinct from old.round) then
		_new := companion.initiative_sorted(new.initiative);
		_old := companion.initiative_sorted(old.initiative);
		if old.round = 0 then new.economy := '{}'::jsonb;
		-- a new turn begins (a different Pokémon, or a new round): that Pokémon gets its action, bonus and reaction back
		elsif new.turn < cardinality(_new) and (new.round is distinct from old.round
			or old.turn >= cardinality(_old) or _old[old.turn + 1] is distinct from _new[new.turn + 1]) then
			new.economy := coalesce(new.economy, '{}'::jsonb) - _new[new.turn + 1];
		end if;
	end if;
	return new;
end
$$;
drop trigger if exists keep_turn on public.campaign_encounters;
create trigger keep_turn before insert or update of initiative, turn, round on public.campaign_encounters
	for each row execute function companion.keep_turn();

-- Spend an action / bonus action / reaction for a Pokémon in the battle. If it is that Pokémon's turn and it has no
-- action left and no usable bonus action (_has_bonus = it knows a bonus-action move it can still use), the turn ends.
create or replace function public.battle_act(_encounter uuid, _pokemon uuid, _cost text, _has_bonus boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_owner uuid;
	_used jsonb;
	_order text[];
	_current text;
	_n int;
	_advance boolean := false;
begin
	if e.status <> 'active' or e.round = 0 then raise exception 'The battle is not running.' using errcode = 'P0001'; end if;
	if _cost not in ('action', 'bonus', 'reaction') then raise exception 'Unknown cost %.', _cost using errcode = '22023'; end if;
	select trainer_id into _owner from public.campaign_pokemon where id = _pokemon;
	if not (companion.is_dm(e.campaign_id) or (_owner is not null and companion.owns_trainer(_owner) and _owner = any (e.participants))) then
		raise exception 'Not your Pokémon.' using errcode = '42501';
	end if;
	_used := coalesce(e.economy -> _pokemon::text, '[]'::jsonb);
	if _used ? _cost then
		raise exception 'No % left this turn.', case _cost when 'bonus' then 'bonus action' else _cost end using errcode = 'P0001';
	end if;
	_used := _used || to_jsonb(_cost);
	_order := companion.initiative_sorted(e.initiative);
	_n := cardinality(_order);
	_current := case when e.turn < _n then _order[e.turn + 1] end;
	_advance := _current = _pokemon::text and _used ? 'action' and (_used ? 'bonus' or not _has_bonus);
	update public.campaign_encounters set
		economy = economy || jsonb_build_object(_pokemon::text, _used),
		turn = case when _advance then case when e.turn + 1 >= _n then 0 else e.turn + 1 end else turn end,
		round = case when _advance and e.turn + 1 >= _n then round + 1 else round end
	where id = _encounter;
	return jsonb_build_object('used', _used, 'turnEnded', _advance);
end
$$;

-- A player ends their own Pokémon's turn early (the DM uses Next turn).
create or replace function public.end_my_turn(_encounter uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_order text[] := companion.initiative_sorted(e.initiative);
	_n int := cardinality(_order);
	_owner uuid;
begin
	if e.status <> 'active' or e.round = 0 or e.turn >= _n then raise exception 'The battle is not running.' using errcode = 'P0001'; end if;
	select trainer_id into _owner from public.campaign_pokemon where id = _order[e.turn + 1]::uuid;
	if not (companion.is_dm(e.campaign_id) or (_owner is not null and companion.owns_trainer(_owner))) then
		raise exception 'It is not your turn.' using errcode = '42501';
	end if;
	update public.campaign_encounters set
		turn = case when e.turn + 1 >= _n then 0 else e.turn + 1 end,
		round = case when e.turn + 1 >= _n then round + 1 else round end
	where id = _encounter;
end
$$;

revoke execute on function public.set_item_quantity(uuid, text, int) from anon;
revoke execute on function public.battle_act(uuid, uuid, text, boolean) from anon;
revoke execute on function public.end_my_turn(uuid) from anon;
