-- Phase 7: battles on the players' screens, plus owner requests (2026-11-14):
--   * party size: campaign default 6, DM can override per trainer (campaign_trainers.party_size)
--   * Pokédex "seen": every Pokémon in an encounter you take part in (incl. the opposing trainer's team),
--     and every Pokémon in the OTHER players' parties (not their PCs)
-- Poke5e 2024 combat: one initiative roll per Pokémon in battle with the Pokémon's initiative bonus; the trainer acts
-- with their first Pokémon. Players roll at the table and type their total; the app only shows the modifier.

-- ---------------------------------------------------------------- per-trainer party size
alter table public.campaign_trainers add column party_size int check (party_size between 1 and 12);

create or replace function companion.party_limit(_trainer uuid) returns int
language sql stable security definer set search_path = '' as $$
	select coalesce(t.party_size, (c.settings ->> 'partySize')::int, 6)
	from public.campaign_trainers t join public.campaigns c on c.id = t.campaign_id where t.id = _trainer
$$;

create or replace function companion.guard_party_size() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
	_max int;
	_count int;
begin
	if new.location <> 'party' or new.trainer_id is null then return new; end if;
	_max := companion.party_limit(new.trainer_id);
	select count(*) into _count from public.campaign_pokemon p
	where p.trainer_id = new.trainer_id and p.location = 'party' and p.id <> new.id;
	if _count >= _max then
		raise exception 'Party is full (% Pokémon).', _max using errcode = '23514';
	end if;
	return new;
end
$$;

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
		or new.party_size is distinct from old.party_size
		or new.source_ref is distinct from old.source_ref then
		raise exception 'Only the DM can change that.' using errcode = '42501';
	end if;
	return new;
end
$$;

-- arrange_pokemon: use the trainer's own party limit.
create or replace function public.arrange_pokemon(_trainer uuid, _party uuid[], _boxes jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
	_campaign uuid;
	_max int;
	_listed uuid[];
	_owned uuid[];
	_box jsonb;
	_b int := 0;
	_i int;
begin
	select t.campaign_id into _campaign from public.campaign_trainers t where t.id = _trainer;
	if _campaign is null or not (companion.owns_trainer(_trainer) or companion.is_dm(_campaign)) then
		raise exception 'Not your trainer.' using errcode = '42501';
	end if;
	_max := companion.party_limit(_trainer);
	if coalesce(array_length(_party, 1), 0) > _max then
		raise exception 'Party is full (% Pokémon).', _max using errcode = '23514';
	end if;
	select coalesce(_party, '{}') || coalesce(array_agg(x::uuid), '{}')
	into _listed
	from jsonb_array_elements(coalesce(_boxes, '[]'::jsonb)) b, jsonb_array_elements_text(b) x;
	select coalesce(array_agg(p.id), '{}') into _owned from public.campaign_pokemon p where p.trainer_id = _trainer;
	if (select count(distinct x) from unnest(_listed) x) <> coalesce(array_length(_listed, 1), 0)
		or not (_listed @> _owned and _owned @> _listed) then
		raise exception 'The layout must list each of your Pokémon exactly once.' using errcode = '22023';
	end if;
	update public.campaign_pokemon set location = 'none' where trainer_id = _trainer;
	for _i in 1 .. coalesce(array_length(_party, 1), 0) loop
		update public.campaign_pokemon set location = 'party', box = 0, slot = _i - 1 where id = _party[_i];
	end loop;
	for _box in select value from jsonb_array_elements(coalesce(_boxes, '[]'::jsonb)) loop
		update public.campaign_pokemon p set location = 'box', box = _b, slot = x.ord - 1
		from jsonb_array_elements_text(_box) with ordinality as x(id, ord)
		where p.id = x.id::uuid;
		_b := _b + 1;
	end loop;
end
$$;

-- ---------------------------------------------------------------- Pokédex "seen"
create or replace function companion.add_seen(_trainer uuid, _species text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare _prev text := coalesce(current_setting('companion.bypass_guard', true), 'off');
begin
	if _trainer is null or coalesce(array_length(_species, 1), 0) = 0 then return; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_trainers t set pokedex = jsonb_set(
		coalesce(t.pokedex, '{}'::jsonb), '{seen}',
		(select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (
			select jsonb_array_elements_text(coalesce(t.pokedex -> 'seen', '[]'::jsonb)) x union select unnest(_species)
		) s)
	)
	where t.id = _trainer and not (coalesce(t.pokedex -> 'seen', '[]'::jsonb) @> to_jsonb(_species));
	-- Restore rather than switch off: this runs inside other checked functions that still need the bypass.
	perform set_config('companion.bypass_guard', _prev, true);
end
$$;

-- Every participant has seen every Pokémon in an active encounter (wild ones and the opposing trainer's team).
create or replace function companion.mark_encounter_seen(_encounter uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_species text[];
	_t uuid;
begin
	select * into e from public.campaign_encounters where id = _encounter;
	if not found or e.status <> 'active' then return; end if;
	select coalesce(array_agg(distinct p.species_id), '{}') into _species from public.campaign_pokemon p
	where p.encounter_id = e.id or (e.npc_trainer_id is not null and p.trainer_id = e.npc_trainer_id and p.location = 'party');
	foreach _t in array e.participants loop perform companion.add_seen(_t, _species); end loop;
end
$$;

create or replace function companion.encounter_seen_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	perform companion.mark_encounter_seen(new.id);
	return null;
end
$$;
create trigger encounter_seen after insert or update of status, participants on public.campaign_encounters
	for each row execute function companion.encounter_seen_trigger();

-- Other players see what's in your party (not your PC).
create or replace function companion.party_seen_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
declare _t uuid;
begin
	if new.location <> 'party' or new.trainer_id is null then return null; end if;
	if not exists (select 1 from public.campaign_trainers o where o.id = new.trainer_id and o.owner_id is not null) then return null; end if;
	for _t in select t.id from public.campaign_trainers t
		where t.campaign_id = new.campaign_id and t.owner_id is not null and t.id <> new.trainer_id loop
		perform companion.add_seen(_t, array[new.species_id]);
	end loop;
	return null;
end
$$;
create trigger party_seen after insert or update of location, species_id, trainer_id on public.campaign_pokemon
	for each row execute function companion.party_seen_trigger();

-- Backfill: everyone has seen the other players' current parties.
do $$
declare r record;
begin
	for r in select p.* from public.campaign_pokemon p join public.campaign_trainers o on o.id = p.trainer_id
		where p.location = 'party' and o.owner_id is not null loop
		perform companion.add_seen(t.id, array[r.species_id])
		from public.campaign_trainers t where t.campaign_id = r.campaign_id and t.owner_id is not null and t.id <> r.trainer_id;
	end loop;
end $$;

-- ---------------------------------------------------------------- battle state
-- initiative: [{ "pokemonId", "trainerId" (null for wild), "side": "player" | "enemy", "total": int | null }]
-- active: { "<trainerId or 'wild'>": "<pokemonId>" }   fought: [pokemonId] (player Pokémon that took part, for XP)
alter table public.campaign_encounters
	add column initiative jsonb not null default '[]'::jsonb,
	add column turn int not null default 0,
	add column round int not null default 0,
	add column active jsonb not null default '{}'::jsonb,
	add column fought jsonb not null default '[]'::jsonb,
	add column defeated jsonb not null default '[]'::jsonb,
	add column caught jsonb not null default '[]'::jsonb;

-- Enemy HP changes must reach players' screens: bump the encounter whenever one of its Pokémon changes.
create or replace function companion.bump_encounter() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	if new.encounter_id is not null then
		update public.campaign_encounters set updated_at = now() where id = new.encounter_id and status = 'active';
	end if;
	return null;
end
$$;
create trigger bump_encounter after update on public.campaign_pokemon
	for each row when (old.hp_current is distinct from new.hp_current or old.status is distinct from new.status or old.trainer_id is distinct from new.trainer_id)
	execute function companion.bump_encounter();

create or replace function companion.encounter_access(_encounter uuid) returns public.campaign_encounters
language plpgsql stable security definer set search_path = '' as $$
declare e public.campaign_encounters;
begin
	select * into e from public.campaign_encounters where id = _encounter;
	if not found then raise exception 'No such encounter.' using errcode = 'P0002'; end if;
	if not (companion.is_dm(e.campaign_id) or (e.status <> 'draft' and exists (
		select 1 from public.campaign_trainers t where t.id = any (e.participants) and t.owner_id = auth.uid()
	))) then
		raise exception 'You are not in this encounter.' using errcode = '42501';
	end if;
	return e;
end
$$;

-- Starts the battle: one initiative slot per Pokémon in battle (each player's lead, every wild Pokémon or the NPC's lead).
create or replace function public.start_battle(_encounter uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_init jsonb := '[]'::jsonb;
	_active jsonb := '{}'::jsonb;
	_t uuid;
	_p record;
begin
	select * into e from public.campaign_encounters where id = _encounter for update;
	if not found or not companion.is_dm(e.campaign_id) then raise exception 'Only the DM can start battles.' using errcode = '42501'; end if;
	foreach _t in array e.participants loop
		select p.id, p.trainer_id into _p from public.campaign_pokemon p
		where p.trainer_id = _t and p.location = 'party' and p.hp_current > 0 order by p.slot limit 1;
		if found then
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', _t, 'side', 'player', 'total', null);
			_active := _active || jsonb_build_object(_t::text, _p.id);
		end if;
	end loop;
	if e.kind = 'trainer' and e.npc_trainer_id is not null then
		select p.id into _p from public.campaign_pokemon p
		where p.trainer_id = e.npc_trainer_id and p.location = 'party' and p.hp_current > 0 order by p.slot limit 1;
		if found then
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', e.npc_trainer_id, 'side', 'enemy', 'total', null);
			_active := _active || jsonb_build_object(e.npc_trainer_id::text, _p.id);
		end if;
	else
		for _p in select p.id from public.campaign_pokemon p where p.encounter_id = e.id and p.trainer_id is null and p.hp_current > 0 order by p.slot loop
			_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', null, 'side', 'enemy', 'total', null);
		end loop;
	end if;
	update public.campaign_encounters set
		status = 'active', initiative = _init, active = _active, turn = 0, round = 1,
		fought = (select coalesce(jsonb_agg(v), '[]'::jsonb) from jsonb_each_text(_active) kv(k, v)
			where k::uuid = any (e.participants)),
		log = log || to_jsonb('Battle started! Roll initiative.'::text)
	where id = _encounter;
end
$$;

-- Players enter their own Pokémon's initiative total (they roll and add the modifier themselves); the DM can set any.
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
		select jsonb_agg(case when x ->> 'pokemonId' = _pokemon::text then jsonb_set(x, '{total}', to_jsonb(_total)) else x end order by ord)
		from jsonb_array_elements(initiative) with ordinality t(x, ord)
	) where id = _encounter;
end
$$;

create or replace function public.next_turn(_encounter uuid, _step int default 1) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_n int := greatest(1, jsonb_array_length(e.initiative));
	_turn int;
	_round int := e.round;
begin
	if not companion.is_dm(e.campaign_id) then raise exception 'Only the DM advances turns.' using errcode = '42501'; end if;
	_turn := e.turn + _step;
	if _turn >= _n then _turn := 0; _round := _round + 1; end if;
	if _turn < 0 then _turn := _n - 1; _round := greatest(1, _round - 1); end if;
	update public.campaign_encounters set turn = _turn, round = _round where id = _encounter;
end
$$;

-- A player switches their active Pokémon (or the DM switches anyone's). The newcomer takes the same initiative slot.
create or replace function public.switch_pokemon(_encounter uuid, _trainer uuid, _pokemon uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	_old uuid;
	p public.campaign_pokemon;
begin
	if not (companion.is_dm(e.campaign_id) or companion.owns_trainer(_trainer)) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	select * into p from public.campaign_pokemon where id = _pokemon and trainer_id = _trainer and location = 'party';
	if not found then raise exception 'That Pokémon is not in the party.' using errcode = 'P0002'; end if;
	if p.hp_current <= 0 then raise exception '% has fainted.', coalesce(p.nickname, p.species_id) using errcode = 'P0001'; end if;
	_old := (e.active ->> _trainer::text)::uuid;
	update public.campaign_encounters set
		active = active || jsonb_build_object(_trainer::text, _pokemon),
		initiative = (select coalesce(jsonb_agg(case when x ->> 'pokemonId' = _old::text then jsonb_set(x, '{pokemonId}', to_jsonb(_pokemon)) else x end order by ord), '[]'::jsonb)
			from jsonb_array_elements(initiative) with ordinality t(x, ord)),
		fought = case when fought @> to_jsonb(array[_pokemon::text]) or e.npc_trainer_id = _trainer then fought else fought || to_jsonb(_pokemon::text) end,
		log = log || to_jsonb(format('%s sent out %s!', (select name from public.campaign_trainers where id = _trainer), coalesce(p.nickname, initcap(p.species_id))))
	where id = _encounter;
end
$$;

-- A player reports the damage their attack dealt to an enemy (they roll and do the maths at the table).
-- The DM can apply damage or healing to anything. Negative amounts heal.
create or replace function public.encounter_damage(_encounter uuid, _target uuid, _amount int, _note text default null) returns int
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	p public.campaign_pokemon;
	_dm boolean := companion.is_dm(e.campaign_id);
	_hp int;
	_name text;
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
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_pokemon set hp_current = _hp where id = _target;
	perform set_config('companion.bypass_guard', 'off', true);
	_name := coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')));
	update public.campaign_encounters set
		log = log || to_jsonb(coalesce(_note || ' ', '') || case when _amount >= 0 then format('%s took %s damage.', _name, _amount) else format('%s recovered %s HP.', _name, -_amount) end)
			|| case when _hp = 0 and p.hp_current > 0 then to_jsonb(format('%s fainted!', _name)) else '[]'::jsonb end,
		defeated = case when _hp = 0 and (coalesce(p.encounter_id = e.id, false) or coalesce(p.trainer_id = e.npc_trainer_id, false)) and not defeated @> to_jsonb(array[_target::text])
			then defeated || to_jsonb(_target::text) else defeated end
	where id = _encounter;
	return _hp;
end
$$;

-- Throw a Poké Ball at a wild Pokémon in this encounter: uses the ball, compares the player's roll with the
-- Poke5e 2024 catch DC (10 + level + floor(SR), −5 under half HP, −5 more under 10%). On success the Pokémon joins
-- the thrower (party if there's room, else the first PC box with space) and counts as caught in their Pokédex.
create or replace function public.attempt_capture(_encounter uuid, _trainer uuid, _target uuid, _ball text, _roll int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_access(_encounter);
	p public.campaign_pokemon;
	_sr numeric;
	_dc int;
	_qty int;
	_box int;
	_boxsize int;
	_in_party int;
	_where text;
	_ratio numeric;
	_name text;
	_ball_name text := initcap(replace(_ball, '-', ' '));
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

	select sr into _sr from public.game_species where id = p.species_id;
	_ratio := p.hp_current::numeric / greatest(1, p.hp_max);
	_dc := 10 + p.level + floor(coalesce(_sr, 0))::int - 5 * ((_ratio < 0.5)::int + (_ratio < 0.1)::int);
	_name := coalesce(p.nickname, initcap(replace(p.species_id, '-', ' ')));

	if _roll < _dc then
		update public.campaign_encounters set log = log || to_jsonb(format('%s threw a %s… %s broke free! (%s vs DC %s)', (select name from public.campaign_trainers where id = _trainer), _ball_name, _name, _roll, _dc))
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
		log = log || to_jsonb(format('Gotcha! %s was caught by %s! (%s vs DC %s)', _name, (select name from public.campaign_trainers where id = _trainer), _roll, _dc))
	where id = _encounter;
	perform set_config('companion.bypass_guard', 'off', true);
	return jsonb_build_object('caught', true, 'dc', _dc, 'placed', _where);
end
$$;

-- What a participant may see of an encounter: everything about their own side, opponents filtered by "reveal".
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
		'enemies', coalesce((
			select jsonb_agg(jsonb_build_object(
				'id', p.id, 'speciesId', p.species_id, 'nickname', p.nickname, 'shiny', p.shiny, 'status', p.status,
				'trainerId', p.trainer_id, 'level', case when _lv then p.level end,
				'hp', case when _hp then jsonb_build_object('current', p.hp_current, 'max', p.hp_max)
					else jsonb_build_object('fainted', p.hp_current = 0) end,
				'moves', case when _mv then p.moves end,
				'dex', case when _dm then (p.attributes ->> 'dex')::int end,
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

-- End of battle: the DM confirms awards (proposed by the app, editable), applied atomically.
-- _awards: [{ "trainerId", "money", "pokemon": [{ "id", "exp" }] }]
create or replace function public.end_encounter(_encounter uuid, _awards jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	a jsonb;
	m jsonb;
begin
	select * into e from public.campaign_encounters where id = _encounter for update;
	if not found or not companion.is_dm(e.campaign_id) then raise exception 'Only the DM can end battles.' using errcode = '42501'; end if;
	for a in select value from jsonb_array_elements(coalesce(_awards, '[]'::jsonb)) loop
		update public.campaign_trainers set money = money + greatest(0, coalesce((a ->> 'money')::int, 0))
		where id = (a ->> 'trainerId')::uuid and campaign_id = e.campaign_id;
		for m in select value from jsonb_array_elements(coalesce(a -> 'pokemon', '[]'::jsonb)) loop
			update public.campaign_pokemon set exp = exp + greatest(0, coalesce((m ->> 'exp')::int, 0))
			where id = (m ->> 'id')::uuid and trainer_id = (a ->> 'trainerId')::uuid;
		end loop;
	end loop;
	update public.campaign_encounters set status = 'ended', log = log || to_jsonb('The battle is over!'::text) where id = _encounter;
end
$$;

revoke execute on function public.start_battle(uuid) from anon;
revoke execute on function public.set_initiative(uuid, uuid, int) from anon;
revoke execute on function public.next_turn(uuid, int) from anon;
revoke execute on function public.switch_pokemon(uuid, uuid, uuid) from anon;
revoke execute on function public.encounter_damage(uuid, uuid, int, text) from anon;
revoke execute on function public.attempt_capture(uuid, uuid, uuid, text, int) from anon;
revoke execute on function public.encounter_view(uuid) from anon;
revoke execute on function public.end_encounter(uuid, jsonb) from anon;
