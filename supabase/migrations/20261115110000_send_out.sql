-- Owner request: the DM chooses HOW MANY Pokémon each trainer sends out at once (double/triple battles, an NPC
-- sending out three against a party of players, …). Applies to the NPC trainer and to every player.
--   send_out: { "<trainerId>": n }   (missing = 1)
--   active:   { "<trainerId>": ["<pokemonId>", …] }   (was a single id per trainer)

alter table public.campaign_encounters add column if not exists send_out jsonb not null default '{}'::jsonb;

update public.campaign_encounters set active = coalesce((
	select jsonb_object_agg(k, case when jsonb_typeof(v) = 'array' then v else jsonb_build_array(v) end)
	from jsonb_each(active) kv(k, v)), '{}'::jsonb)
where active <> '{}'::jsonb;

create or replace function companion.send_out_limit(e public.campaign_encounters, _trainer uuid) returns int
language sql immutable set search_path = '' as $$
	select greatest(1, least(6, coalesce((e.send_out ->> _trainer::text)::int, 1)))
$$;

-- The DM sets how many Pokémon a trainer has out at once (before or during the battle).
create or replace function public.set_send_out(_encounter uuid, _trainer uuid, _count int) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.campaign_encounters := companion.encounter_access(_encounter);
begin
	if not companion.is_dm(e.campaign_id) then raise exception 'Only the DM sets how many Pokémon are sent out.' using errcode = '42501'; end if;
	if not (_trainer = any (e.participants) or _trainer = e.npc_trainer_id) then raise exception 'That trainer is not in this battle.' using errcode = '42501'; end if;
	if _count is null or _count < 1 or _count > 6 then raise exception 'Choose 1 to 6 Pokémon.' using errcode = '22023'; end if;
	update public.campaign_encounters set send_out = send_out || jsonb_build_object(_trainer::text, _count) where id = _encounter;
end
$$;

-- Start: the NPC trainer sends out the Pokémon the DM picked (in that order, up to its send-out count; topped up
-- from the party order if fewer were picked). Players then choose their own.
drop function if exists public.start_battle(uuid, uuid);
create or replace function public.start_battle(_encounter uuid, _npc_leads uuid[] default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_init jsonb := '[]'::jsonb;
	_out jsonb := '[]'::jsonb;
	_names text;
	_p record;
begin
	select * into e from public.campaign_encounters where id = _encounter for update;
	if not found or not companion.is_dm(e.campaign_id) then raise exception 'Only the DM can start battles.' using errcode = '42501'; end if;
	if e.kind = 'trainer' and e.npc_trainer_id is not null then
		for _p in select p.id, coalesce(p.nickname, initcap(replace(p.species_id, '-', ' '))) as nm from public.campaign_pokemon p
			where p.trainer_id = e.npc_trainer_id and p.location = 'party' and p.hp_current > 0
			order by coalesce(array_position(_npc_leads, p.id), 1000), p.slot
			limit companion.send_out_limit(e, e.npc_trainer_id) loop
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', e.npc_trainer_id, 'side', 'enemy', 'total', null);
			_out := _out || to_jsonb(_p.id);
			_names := coalesce(_names || ' and ', '') || _p.nm;
		end loop;
	else
		for _p in select p.id from public.campaign_pokemon p where p.encounter_id = e.id and p.trainer_id is null and p.hp_current > 0 order by p.slot loop
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', null, 'side', 'enemy', 'total', null);
		end loop;
	end if;
	update public.campaign_encounters set
		status = 'active', initiative = _init,
		active = case when jsonb_array_length(_out) > 0 then jsonb_build_object(e.npc_trainer_id::text, _out) else '{}'::jsonb end,
		turn = 0, round = 1, fought = '[]'::jsonb, fled = '[]'::jsonb,
		log = log || to_jsonb('Battle started! Choose your Pokémon.'::text)
			|| case when _names is not null then to_jsonb(format('%s sent out %s!', (select name from public.campaign_trainers where id = e.npc_trainer_id), _names)) else '[]'::jsonb end
	where id = _encounter;
end
$$;

-- Send out a Pokémon. With room (fewer out than the send-out count) it joins the battle with its own initiative
-- slot; otherwise it replaces _replace (or the only one out), taking over that Pokémon's initiative slot.
drop function if exists public.switch_pokemon(uuid, uuid, uuid);
create or replace function public.switch_pokemon(_encounter uuid, _trainer uuid, _pokemon uuid, _replace uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_out jsonb;
	_old uuid;
	_side text;
	p public.campaign_pokemon;
	_name text;
begin
	if not (companion.is_dm(e.campaign_id) or companion.owns_trainer(_trainer)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if e.status <> 'active' then raise exception 'This battle is over.' using errcode = 'P0001'; end if;
	if not (_trainer = any (e.participants) or _trainer = e.npc_trainer_id) then raise exception 'That trainer is not in this battle.' using errcode = '42501'; end if;
	select * into p from public.campaign_pokemon where id = _pokemon and trainer_id = _trainer and location = 'party';
	if not found then raise exception 'That Pokémon is not in the party.' using errcode = 'P0002'; end if;
	if p.hp_current <= 0 then raise exception '% has fainted.', coalesce(p.nickname, p.species_id) using errcode = 'P0001'; end if;
	_out := coalesce(e.active -> _trainer::text, '[]'::jsonb);
	if _out @> to_jsonb(array[_pokemon::text]) then return; end if;
	if _replace is not null then
		if not _out @> to_jsonb(array[_replace::text]) then raise exception 'That Pokémon is not out.' using errcode = 'P0002'; end if;
		_old := _replace;
	elsif jsonb_array_length(_out) >= companion.send_out_limit(e, _trainer) then
		if jsonb_array_length(_out) = 1 then _old := (_out ->> 0)::uuid;
		else raise exception 'Already % Pokémon out. Choose which one to swap.', jsonb_array_length(_out) using errcode = 'P0001'; end if;
	end if;
	_side := case when _trainer = e.npc_trainer_id then 'enemy' else 'player' end;
	_name := coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')));
	update public.campaign_encounters set
		active = active || jsonb_build_object(_trainer::text, case when _old is null then _out || to_jsonb(_pokemon::text)
			else (select jsonb_agg(case when x = _old::text then _pokemon::text else x end order by ord) from jsonb_array_elements_text(_out) with ordinality t(x, ord)) end),
		initiative = case
			when _old is null or not exists (select 1 from jsonb_array_elements(initiative) x where x ->> 'pokemonId' = _old::text)
				then initiative || jsonb_build_object('pokemonId', _pokemon, 'trainerId', _trainer, 'side', _side, 'total', null)
			else (select jsonb_agg(case when x ->> 'pokemonId' = _old::text then jsonb_set(x, '{pokemonId}', to_jsonb(_pokemon)) else x end order by ord)
				from jsonb_array_elements(initiative) with ordinality t(x, ord)) end,
		fought = case when fought @> to_jsonb(array[_pokemon::text]) or _side = 'enemy' then fought else fought || to_jsonb(_pokemon::text) end,
		log = log || to_jsonb(case when _old is null then format('%s sent out %s!', (select name from public.campaign_trainers where id = _trainer), _name)
			else format('%s withdrew %s and sent out %s!', (select name from public.campaign_trainers where id = _trainer),
				(select coalesce(nickname, initcap(replace(species_id, '-', ' '))) from public.campaign_pokemon where id = _old), _name) end)
	where id = _encounter;
end
$$;

-- Battle view: each player's Pokémon out is now a list; also how many more healthy Pokémon they could send.
create or replace function public.encounter_view(_encounter uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_dm boolean := companion.is_dm(e.campaign_id);
	_hp boolean := _dm or coalesce((e.reveal ->> 'hp')::boolean, true);
	_lv boolean := _dm or coalesce((e.reveal ->> 'level')::boolean, true);
	_mv boolean := _dm or coalesce((e.reveal ->> 'moves')::boolean, false);
begin
	return jsonb_build_object(
		'encounter', to_jsonb(e) - 'config',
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

revoke execute on function public.set_send_out(uuid, uuid, int) from anon;
revoke execute on function public.start_battle(uuid, uuid[]) from anon;
revoke execute on function public.switch_pokemon(uuid, uuid, uuid, uuid) from anon;
