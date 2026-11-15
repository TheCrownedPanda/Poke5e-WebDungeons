-- Owner feedback (party order matters): nobody's first party slot is dragged into a fight any more. When the DM
-- starts a battle, each player is asked which Pokémon to throw out; the DM picks the opposing trainer's opener.
-- The DM also plays the opposing side from the same Fight / Bag / Pokémon / Run menu as the players.

-- fled: wild Pokémon that ran away (no XP, no capture)
alter table public.campaign_encounters add column if not exists fled jsonb not null default '[]'::jsonb;

drop function if exists public.start_battle(uuid);
create or replace function public.start_battle(_encounter uuid, _npc_lead uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_init jsonb := '[]'::jsonb;
	_active jsonb := '{}'::jsonb;
	_p record;
	_lead uuid;
begin
	select * into e from public.campaign_encounters where id = _encounter for update;
	if not found or not companion.is_dm(e.campaign_id) then raise exception 'Only the DM can start battles.' using errcode = '42501'; end if;
	if e.kind = 'trainer' and e.npc_trainer_id is not null then
		select p.id into _p from public.campaign_pokemon p
		where p.trainer_id = e.npc_trainer_id and p.location = 'party' and p.hp_current > 0
		order by (p.id = _npc_lead) desc, p.slot limit 1;
		if found then
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', e.npc_trainer_id, 'side', 'enemy', 'total', null);
			_active := _active || jsonb_build_object(e.npc_trainer_id::text, _p.id);
			_lead := _p.id;
		end if;
	else
		for _p in select p.id from public.campaign_pokemon p where p.encounter_id = e.id and p.trainer_id is null and p.hp_current > 0 order by p.slot loop
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', null, 'side', 'enemy', 'total', null);
		end loop;
	end if;
	update public.campaign_encounters set
		status = 'active', initiative = _init, active = _active, turn = 0, round = 1, fought = '[]'::jsonb, fled = '[]'::jsonb,
		log = log || to_jsonb('Battle started! Choose your Pokémon.'::text)
			|| case when _lead is not null then to_jsonb(format('%s sent out %s!',
				(select name from public.campaign_trainers where id = e.npc_trainer_id),
				(select coalesce(nickname, initcap(replace(species_id, '-', ' '))) from public.campaign_pokemon where id = _lead))) else '[]'::jsonb end
	where id = _encounter;
end
$$;

-- Sending out a Pokémon. The first one a trainer sends out joins the initiative order (its total still to be rolled);
-- later switches take over the outgoing Pokémon's initiative slot.
create or replace function public.switch_pokemon(_encounter uuid, _trainer uuid, _pokemon uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_old uuid;
	_side text;
	p public.campaign_pokemon;
begin
	if not (companion.is_dm(e.campaign_id) or companion.owns_trainer(_trainer)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if e.status <> 'active' then raise exception 'This battle is over.' using errcode = 'P0001'; end if;
	if not (_trainer = any (e.participants) or _trainer = e.npc_trainer_id) then raise exception 'That trainer is not in this battle.' using errcode = '42501'; end if;
	select * into p from public.campaign_pokemon where id = _pokemon and trainer_id = _trainer and location = 'party';
	if not found then raise exception 'That Pokémon is not in the party.' using errcode = 'P0002'; end if;
	if p.hp_current <= 0 then raise exception '% has fainted.', coalesce(p.nickname, p.species_id) using errcode = 'P0001'; end if;
	_old := (e.active ->> _trainer::text)::uuid;
	if _old = _pokemon then return; end if;
	_side := case when _trainer = e.npc_trainer_id then 'enemy' else 'player' end;
	update public.campaign_encounters set
		active = active || jsonb_build_object(_trainer::text, _pokemon),
		initiative = case
			when _old is null or not exists (select 1 from jsonb_array_elements(initiative) x where x ->> 'pokemonId' = _old::text)
				then initiative || jsonb_build_object('pokemonId', _pokemon, 'trainerId', _trainer, 'side', _side, 'total', null)
			else (select jsonb_agg(case when x ->> 'pokemonId' = _old::text then jsonb_set(x, '{pokemonId}', to_jsonb(_pokemon)) else x end order by ord)
				from jsonb_array_elements(initiative) with ordinality t(x, ord)) end,
		fought = case when fought @> to_jsonb(array[_pokemon::text]) or _side = 'enemy' then fought else fought || to_jsonb(_pokemon::text) end,
		log = log || to_jsonb(format('%s sent out %s!', (select name from public.campaign_trainers where id = _trainer), coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')))))
	where id = _encounter;
end
$$;

-- The DM spends PP for an opposing Pokémon's move (players spend their own through the normal Pokémon update).
create or replace function public.battle_spend_pp(_encounter uuid, _pokemon uuid, _move text) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.campaign_encounters := companion.encounter_access(_encounter);
begin
	if not companion.is_dm(e.campaign_id) then raise exception 'Only the DM plays the opposing side.' using errcode = '42501'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_pokemon set moves = (
		select coalesce(jsonb_agg(case when m ->> 'moveId' = _move then jsonb_set(m, '{ppUsed}', to_jsonb(coalesce((m ->> 'ppUsed')::int, 0) + 1)) else m end order by ord), '[]'::jsonb)
		from jsonb_array_elements(moves) with ordinality t(m, ord))
	where id = _pokemon and (encounter_id = e.id or trainer_id = e.npc_trainer_id);
	perform set_config('companion.bypass_guard', 'off', true);
end
$$;

-- Run. A wild Pokémon run by the DM flees the battle; a player's attempt is announced so the DM can rule on it.
create or replace function public.battle_run(_encounter uuid, _pokemon uuid default null, _trainer uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	p public.campaign_pokemon;
begin
	if e.status <> 'active' then raise exception 'This battle is over.' using errcode = 'P0001'; end if;
	if _pokemon is not null then
		if not companion.is_dm(e.campaign_id) then raise exception 'Only the DM plays the opposing side.' using errcode = '42501'; end if;
		select * into p from public.campaign_pokemon where id = _pokemon and encounter_id = e.id and trainer_id is null;
		if not found then raise exception 'Only wild Pokémon can flee.' using errcode = 'P0001'; end if;
		update public.campaign_encounters set
			fled = case when fled @> to_jsonb(array[_pokemon::text]) then fled else fled || to_jsonb(_pokemon::text) end,
			initiative = (select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) from jsonb_array_elements(initiative) with ordinality t(x, ord) where x ->> 'pokemonId' <> _pokemon::text),
			log = log || to_jsonb(format('The wild %s fled!', coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')))))
		where id = _encounter;
	else
		if not (companion.owns_trainer(_trainer) or companion.is_dm(e.campaign_id)) or not (_trainer = any (e.participants)) then
			raise exception 'Not your trainer.' using errcode = '42501';
		end if;
		update public.campaign_encounters set
			log = log || to_jsonb(case when e.kind = 'trainer' then format('%s tried to run, but there''s no running from a trainer battle!', (select name from public.campaign_trainers where id = _trainer))
				else format('%s is trying to run away!', (select name from public.campaign_trainers where id = _trainer)) end)
		where id = _encounter;
	end if;
end
$$;

-- Battle view: the DM also gets the opposing Pokémon's attributes (for move to-hit/damage hints) and fled flags.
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
				'active', (select jsonb_build_object('id', p.id, 'speciesId', p.species_id, 'nickname', p.nickname, 'shiny', p.shiny,
					'level', p.level, 'hp', jsonb_build_object('current', p.hp_current, 'max', p.hp_max), 'dex', (p.attributes ->> 'dex')::int)
					from public.campaign_pokemon p where p.id = (e.active ->> t.id::text)::uuid)
			))
			from public.campaign_trainers t where t.id = any (e.participants)
		), '[]'::jsonb)
	);
end
$$;

revoke execute on function public.start_battle(uuid, uuid) from anon;
revoke execute on function public.battle_spend_pp(uuid, uuid, text) from anon;
revoke execute on function public.battle_run(uuid, uuid, uuid) from anon;
