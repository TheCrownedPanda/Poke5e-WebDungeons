-- Owner feedback (2026-11-16) on Explore, and a DM "lock" for stolen Pokémon.
--  * Paths can lead to nothing, and hints follow a trail: an empty path can carry the trail of a nearby Pokémon
--    (speciesId + clue level) so the next fork's hints get more specific until it's found.
--  * Wild Pokémon can drop an item (themed to the biome / the Pokémon) when defeated; it goes to a random party member.
--  * The DM sets how many steps a journey lasts (settings.exploreSteps) and which biomes players may explore
--    (settings.exploreBiomes; empty = any).
--  * hold_pokemon / release_pokemon: the DM takes a player's Pokémon away (stolen by Team Rocket…) — it leaves the
--    player's party / PC and sight, optionally to an NPC holder, remembering its original trainer — and gives it back.

alter table public.campaign_expeditions add column max_steps int check (max_steps is null or max_steps between 1 and 200);

create or replace function companion.exp_check_paths(_paths jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
	if jsonb_typeof(_paths) <> 'array' or jsonb_array_length(_paths) not between 1 and 3
		or exists (select 1 from jsonb_array_elements(_paths) p where jsonb_typeof(p) <> 'object'
			or coalesce(p ->> 'dir', '') not in ('left', 'forward', 'right')
			or coalesce(p ->> 'kind', '') not in ('wild', 'trainer', 'shop', 'trader', 'center', 'item', 'nothing')
			or length(coalesce(p ->> 'hint', '')) > 160)
		or (select count(distinct p ->> 'dir') from jsonb_array_elements(_paths) p) <> jsonb_array_length(_paths) then
		raise exception 'Bad paths.' using errcode = '22023';
	end if;
end
$$;

create or replace function public.expedition_start(_trainer uuid, _biome text, _paths jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	_settings jsonb;
	_id uuid;
begin
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or t.owner_id is null or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if not companion.explore_on(t.campaign_id) then raise exception 'Your DM has switched exploring off.' using errcode = 'P0001'; end if;
	select settings into _settings from public.campaigns where id = t.campaign_id;
	if jsonb_typeof(_settings -> 'exploreBiomes') = 'array' and jsonb_array_length(_settings -> 'exploreBiomes') > 0
		and not (_settings -> 'exploreBiomes') ? coalesce(_biome, '') then
		raise exception 'Your DM hasn''t opened that area for exploring.' using errcode = 'P0001';
	end if;
	if exists (select 1 from public.campaign_expeditions where status = 'active' and _trainer = any (members)) then
		raise exception 'You''re already exploring.' using errcode = 'P0001';
	end if;
	if not exists (select 1 from public.campaign_pokemon where trainer_id = _trainer and location = 'party' and hp_current > 0) then
		raise exception 'You need a healthy Pokémon in your party to go exploring.' using errcode = 'P0001';
	end if;
	perform companion.exp_check_paths(_paths);
	insert into public.campaign_expeditions (campaign_id, leader, members, biome, paths, log, max_steps)
	values (t.campaign_id, _trainer, array[_trainer], left(coalesce(_biome, ''), 40), _paths, jsonb_build_array(format('%s set off exploring.', t.name)),
		case when coalesce((_settings ->> 'exploreSteps')::int, 0) > 0 then least(200, (_settings ->> 'exploreSteps')::int) end)
	returning id into _id;
	return _id;
end
$$;

create or replace function public.expedition_go(_expedition uuid, _dir text, _event jsonb, _pokemon jsonb default '[]'::jsonb, _npc jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	e public.campaign_encounters;
	_me uuid;
	_path jsonb;
	_kind text;
	_enc uuid;
	_npc_id uuid;
	_npc_name text;
	m jsonb;
	_i int := 0;
	_ids uuid[] := '{}';
	_drops jsonb := '[]'::jsonb;
	_init jsonb := '[]'::jsonb;
	_out jsonb := '[]'::jsonb;
	_names text;
	_p record;
	_ev jsonb;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or x.status <> 'active' then raise exception 'This expedition is over.' using errcode = 'P0001'; end if;
	_me := companion.exp_caller(x);
	if _me is null then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.event is not null then raise exception 'Deal with what''s in front of you first.' using errcode = 'P0001'; end if;
	if x.max_steps is not null and x.step >= x.max_steps then raise exception 'Your journey is over.' using errcode = 'P0001'; end if;
	select p into _path from jsonb_array_elements(x.paths) p where p ->> 'dir' = _dir;
	if _path is null then raise exception 'There''s no path that way.' using errcode = 'P0001'; end if;
	if _me <> x.leader then
		if (select count(*) from jsonb_object_keys(x.votes)) < cardinality(x.members) then raise exception 'Waiting for everyone to choose.' using errcode = 'P0001'; end if;
		if companion.exp_winner(x) <> _dir then raise exception 'The party picked another path.' using errcode = 'P0001'; end if;
	end if;
	_kind := _path ->> 'kind';
	if coalesce(_event ->> 'kind', '') <> _kind then raise exception 'That isn''t what''s down this path.' using errcode = '22023'; end if;
	_ev := jsonb_build_object('kind', _kind, 'dir', _dir, 'hint', _path ->> 'hint', 'title', left(coalesce(_event ->> 'title', ''), 160), 'done', '{}'::jsonb);

	if _kind in ('wild', 'trainer') then
		if jsonb_typeof(_pokemon) <> 'array' or jsonb_array_length(_pokemon) not between 1 and 6 then raise exception 'Bad Pokémon.' using errcode = '22023'; end if;
		for m in select value from jsonb_array_elements(_pokemon) loop perform companion.exp_check_mon(m); end loop;
		perform set_config('companion.bypass_guard', 'on', true);
		if _kind = 'trainer' then
			_npc_name := left(coalesce(nullif(trim(_npc ->> 'name'), ''), 'Trainer'), 40);
			insert into public.campaign_trainers (campaign_id, owner_id, name, sheet)
			values (x.campaign_id, null, _npc_name, jsonb_build_object('avatar', _npc ->> 'avatar', 'expedition', true))
			returning id into _npc_id;
		end if;
		insert into public.campaign_encounters (campaign_id, kind, title, status, biome, participants, expedition_id, npc_trainer_id, prize_money, created_by, send_out)
		values (x.campaign_id, _kind, left(coalesce(nullif(trim(_event ->> 'title'), ''), case when _kind = 'wild' then 'Wild Pokémon!' else 'Trainer battle!' end), 80),
			'active', nullif(x.biome, ''), x.members, x.id, _npc_id,
			case when _kind = 'trainer' then least(20000, greatest(0, coalesce((_npc ->> 'prize')::int, 0))) else 0 end, auth.uid(),
			case when _npc_id is not null then jsonb_build_object(_npc_id::text, least(cardinality(x.members), jsonb_array_length(_pokemon))) else '{}'::jsonb end)
		returning * into e;
		_enc := e.id;
		for m in select value from jsonb_array_elements(_pokemon) loop
			_ids := _ids || companion.exp_add_mon(x.campaign_id, _npc_id, case when _npc_id is null then _enc end, m, case when _npc_id is null then 'none' else 'party' end, 0, _i);
			_i := _i + 1;
		end loop;
		-- what each wild Pokémon drops when beaten: [{ index, itemId, quantity }] → [{ pokemonId, itemId, quantity }]
		if _kind = 'wild' and jsonb_typeof(_event -> 'drops') = 'array' then
			select coalesce(jsonb_agg(jsonb_build_object('pokemonId', _ids[(d ->> 'index')::int + 1], 'itemId', d ->> 'itemId', 'quantity', least(3, greatest(1, coalesce((d ->> 'quantity')::int, 1))))), '[]'::jsonb)
			into _drops from jsonb_array_elements(_event -> 'drops') d
			where coalesce(d ->> 'itemId', '') <> '' and (d ->> 'index')::int between 0 and cardinality(_ids) - 1;
			_ev := _ev || jsonb_build_object('drops', _drops);
		end if;
		if _npc_id is not null then
			for _p in select p.id, coalesce(p.nickname, initcap(replace(p.species_id, '-', ' '))) as nm from public.campaign_pokemon p
				where p.trainer_id = _npc_id and p.location = 'party' order by p.slot limit companion.send_out_limit(e, _npc_id) loop
				_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', _npc_id, 'side', 'enemy', 'total', null);
				_out := _out || to_jsonb(_p.id);
				_names := coalesce(_names || ' and ', '') || _p.nm;
			end loop;
		else
			for _p in select p.id from public.campaign_pokemon p where p.encounter_id = _enc and p.trainer_id is null order by p.slot loop
				_init := _init || jsonb_build_object('pokemonId', _p.id, 'trainerId', null, 'side', 'enemy', 'total', null);
			end loop;
		end if;
		update public.campaign_encounters set initiative = _init,
			active = case when _npc_id is not null then jsonb_build_object(_npc_id::text, _out) else '{}'::jsonb end,
			turn = 0, round = 1,
			log = log || to_jsonb(case when _npc_id is null then 'Wild Pokémon appeared! Choose your Pokémon.' else format('%s wants to battle! Choose your Pokémon.', _npc_name) end)
				|| case when _names is not null then to_jsonb(format('%s sent out %s!', _npc_name, _names)) else '[]'::jsonb end
		where id = _enc;
		perform set_config('companion.bypass_guard', 'off', true);
	elsif _kind = 'shop' then
		if jsonb_typeof(_event -> 'stock') <> 'array' or jsonb_array_length(_event -> 'stock') not between 1 and 16
			or exists (select 1 from jsonb_array_elements(_event -> 'stock') s where coalesce(s ->> 'itemId', '') = '' or coalesce((s ->> 'price')::int, 0) not between 1 and 1000000) then
			raise exception 'Bad shop.' using errcode = '22023';
		end if;
		_ev := _ev || jsonb_build_object('stock', _event -> 'stock', 'keeper', left(coalesce(_event ->> 'keeper', ''), 40));
	elsif _kind = 'trader' then
		if jsonb_typeof(_event -> 'offers') <> 'array' or jsonb_array_length(_event -> 'offers') not between 1 and 3 then raise exception 'Bad trader.' using errcode = '22023'; end if;
		for m in select value -> 'pokemon' from jsonb_array_elements(_event -> 'offers') loop perform companion.exp_check_mon(m); end loop;
		_ev := _ev || jsonb_build_object('offers', _event -> 'offers', 'taken', '[]'::jsonb, 'keeper', left(coalesce(_event ->> 'keeper', ''), 40));
	elsif _kind = 'item' then
		if coalesce(_event ->> 'itemId', '') = '' or coalesce((_event ->> 'quantity')::int, 0) not between 1 and 5 then raise exception 'Bad item.' using errcode = '22023'; end if;
		_ev := _ev || jsonb_build_object('itemId', _event ->> 'itemId', 'quantity', (_event ->> 'quantity')::int);
	elsif _kind = 'nothing' then
		-- an empty path may still be on the trail of something nearby
		if _path ? 'speciesId' then _ev := _ev || jsonb_build_object('speciesId', _path ->> 'speciesId', 'clue', coalesce((_path ->> 'clue')::int, 0)); end if;
	end if;

	update public.campaign_expeditions set event = _ev, encounter_id = _enc, votes = '{}'::jsonb, paths = '[]'::jsonb, step = step + 1,
		log = log || to_jsonb(format('%s: %s', initcap(_dir), coalesce(nullif(_ev ->> 'title', ''), _kind))), updated_at = now()
	where id = _expedition;
	return jsonb_build_object('encounter', _enc);
end
$$;

-- On to the next fork — or, when the DM's step limit is reached, the journey ends.
create or replace function public.expedition_next(_expedition uuid, _paths jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	e public.campaign_encounters;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or companion.exp_caller(x) is null then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' then raise exception 'This expedition is over.' using errcode = 'P0001'; end if;
	if x.event is null then return; end if;
	perform companion.exp_check_paths(_paths);
	select * into e from public.campaign_encounters where id = x.encounter_id;
	if found and e.status = 'active' then raise exception 'Finish the battle first.' using errcode = 'P0001'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	if found then
		delete from public.campaign_pokemon where encounter_id = e.id and trainer_id is null and held_from is null;
		delete from public.campaign_trainers where id = e.npc_trainer_id and owner_id is null and coalesce((sheet ->> 'expedition')::boolean, false);
	end if;
	perform set_config('companion.bypass_guard', 'off', true);
	if x.max_steps is not null and x.step >= x.max_steps then
		update public.campaign_expeditions set status = 'ended', encounter_id = null, paths = '[]'::jsonb, votes = '{}'::jsonb,
			event = jsonb_build_object('kind', 'end', 'title', 'Your journey is complete!', 'steps', x.step),
			log = log || to_jsonb(format('Journey complete after %s steps.', x.step)), updated_at = now()
		where id = _expedition;
		return;
	end if;
	update public.campaign_expeditions set event = null, encounter_id = null, paths = _paths, votes = '{}'::jsonb, updated_at = now() where id = _expedition;
end
$$;

-- auto_end, now with item drops from the wild Pokémon that were beaten (each to a random party member).
create or replace function public.auto_end(_encounter uuid, _run boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_foes boolean;
	_players boolean;
	_outcome text;
	_xp int := 0;
	_mons uuid[];
	_each int := 0;
	_money int := 0;
	_result jsonb;
	_drops jsonb := '[]'::jsonb;
	d jsonb;
	_to uuid;
	_lines jsonb := '[]'::jsonb;
begin
	select * into e from public.campaign_encounters where id = _encounter for update;
	if not found or e.expedition_id is null then raise exception 'Only exploring battles end themselves.' using errcode = 'P0001'; end if;
	if not exists (select 1 from unnest(e.participants) t where companion.owns_trainer(t)) then raise exception 'You''re not in this battle.' using errcode = '42501'; end if;
	if e.status <> 'active' then return (select event -> 'result' from public.campaign_expeditions where id = e.expedition_id); end if;
	_foes := exists (select 1 from public.campaign_pokemon p
		where ((p.encounter_id = e.id and p.trainer_id is null) or (e.npc_trainer_id is not null and p.trainer_id = e.npc_trainer_id and p.location = 'party'))
			and p.hp_current > 0 and not e.fled @> to_jsonb(array[p.id::text]));
	_players := exists (select 1 from public.campaign_pokemon p where p.trainer_id = any (e.participants) and p.location = 'party' and p.hp_current > 0);
	if not _foes then _outcome := 'won';
	elsif not _players then _outcome := 'lost';
	elsif _run then
		if e.kind <> 'wild' then raise exception 'There''s no running from a trainer battle!' using errcode = 'P0001'; end if;
		_outcome := 'ran';
	else raise exception 'The battle isn''t over yet.' using errcode = 'P0001';
	end if;
	perform set_config('companion.bypass_guard', 'on', true);
	if _outcome = 'won' then
		select coalesce(floor(sum(200 * p.level * coalesce(s.sr, 0))), 0)::int into _xp from public.campaign_pokemon p left join public.game_species s on s.id = p.species_id
		where p.id::text in (select jsonb_array_elements_text(e.defeated) union select c ->> 'pokemonId' from jsonb_array_elements(e.caught) c);
		select coalesce(array_agg(p.id), '{}') into _mons from public.campaign_pokemon p
		where p.id::text in (select jsonb_array_elements_text(e.fought)) and p.trainer_id = any (e.participants);
		if cardinality(_mons) > 0 then
			_each := _xp / cardinality(_mons);
			update public.campaign_pokemon set exp = exp + _each where id = any (_mons);
		end if;
		_money := e.prize_money / greatest(1, cardinality(e.participants));
		if _money > 0 then update public.campaign_trainers set money = money + _money where id = any (e.participants); end if;
		-- drops from beaten (not caught) wild Pokémon
		for d in select value from jsonb_array_elements(coalesce((select event -> 'drops' from public.campaign_expeditions where id = e.expedition_id and encounter_id = e.id), '[]'::jsonb)) loop
			if e.defeated @> to_jsonb(array[d ->> 'pokemonId']) then
				_to := e.participants[1 + floor(random() * cardinality(e.participants))::int];
				insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_to, d ->> 'itemId', (d ->> 'quantity')::int)
				on conflict (trainer_id, item_id) do update set quantity = least(999, public.campaign_inventory.quantity + excluded.quantity);
				_drops := _drops || jsonb_build_object('itemId', d ->> 'itemId', 'quantity', (d ->> 'quantity')::int, 'trainerId', _to,
					'trainer', (select name from public.campaign_trainers where id = _to),
					'from', (select coalesce(nickname, initcap(replace(species_id, '-', ' '))) from public.campaign_pokemon where id = (d ->> 'pokemonId')::uuid));
				_lines := _lines || to_jsonb(format('The %s dropped %s%s! %s picked it up.',
					(select coalesce(nickname, initcap(replace(species_id, '-', ' '))) from public.campaign_pokemon where id = (d ->> 'pokemonId')::uuid),
					case when (d ->> 'quantity')::int > 1 then (d ->> 'quantity') || '× ' else 'a ' end,
					initcap(replace(d ->> 'itemId', '-', ' ')), (select name from public.campaign_trainers where id = _to)));
			end if;
		end loop;
	elsif _outcome = 'lost' then
		perform companion.exp_heal(e.participants);
	end if;
	perform set_config('companion.bypass_guard', 'off', true);
	_result := jsonb_build_object('outcome', _outcome, 'xp', _xp, 'xpEach', _each, 'pokemon', cardinality(coalesce(_mons, '{}')), 'money', _money, 'drops', _drops);
	update public.campaign_encounters set status = 'ended',
		log = log || to_jsonb(case _outcome
			when 'won' then format('You won! %s XP for each Pokémon that fought%s.', _each, case when _money > 0 then format(' and ₽%s each', _money) else '' end)
			when 'lost' then 'You''re out of usable Pokémon… you blacked out and hurried back to a Pokémon Center.'
			else 'Got away safely!' end) || _lines
	where id = _encounter;
	update public.campaign_expeditions set event = jsonb_set(event, '{result}', _result),
		status = case when _outcome = 'lost' then 'ended' else status end,
		log = log || to_jsonb(case _outcome when 'won' then format('Won the battle (%s XP each).', _each) when 'lost' then 'Blacked out. The expedition is over.' else 'Ran away.' end),
		updated_at = now()
	where id = e.expedition_id and encounter_id = e.id;
	return _result;
end
$$;

-- ---------------------------------------------------------------- held (stolen / locked) Pokémon
alter table public.campaign_pokemon
	add column held_from uuid references public.campaign_trainers (id) on delete set null,
	add column held_note text;

create or replace function public.hold_pokemon(_pokemon uuid, _holder uuid default null, _note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_pokemon;
	_slot int;
begin
	select * into p from public.campaign_pokemon where id = _pokemon for update;
	if not found or not companion.is_dm(p.campaign_id) then raise exception 'Only the DM can take Pokémon away.' using errcode = '42501'; end if;
	if p.held_from is not null then raise exception 'That Pokémon is already being held.' using errcode = 'P0001'; end if;
	if p.trainer_id is null or not exists (select 1 from public.campaign_trainers where id = p.trainer_id and owner_id is not null) then
		raise exception 'Only player trainers'' Pokémon can be taken.' using errcode = 'P0001';
	end if;
	if exists (select 1 from public.campaign_encounters e where e.campaign_id = p.campaign_id and e.status = 'active'
		and exists (select 1 from jsonb_each(e.active) a where a.value @> to_jsonb(array[_pokemon::text]))) then
		raise exception 'It''s in a battle right now.' using errcode = 'P0001';
	end if;
	if _holder is not null and not exists (select 1 from public.campaign_trainers where id = _holder and campaign_id = p.campaign_id and owner_id is null) then
		raise exception 'The holder must be one of your NPCs.' using errcode = 'P0001';
	end if;
	select coalesce(max(slot) + 1, 0) into _slot from public.campaign_pokemon where trainer_id = _holder and location = 'box' and box = 0;
	update public.campaign_pokemon set held_from = p.trainer_id, held_note = nullif(left(trim(coalesce(_note, '')), 120), ''),
		trainer_id = _holder, location = case when _holder is null then 'none' else 'box' end, box = 0, slot = case when _holder is null then 0 else _slot end
	where id = _pokemon;
end
$$;

-- Give a held Pokémon back to its original trainer: party if there's room, otherwise the end of their first box.
create or replace function public.release_pokemon(_pokemon uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_pokemon;
	_t uuid;
	_size int;
	_n int;
	_slot int;
begin
	select * into p from public.campaign_pokemon where id = _pokemon for update;
	if not found or not companion.is_dm(p.campaign_id) then raise exception 'Only the DM can give Pokémon back.' using errcode = '42501'; end if;
	_t := p.held_from;
	if _t is null then raise exception 'That Pokémon isn''t being held (or its trainer is gone).' using errcode = 'P0001'; end if;
	if exists (select 1 from public.campaign_encounters e where e.campaign_id = p.campaign_id and e.status = 'active'
		and exists (select 1 from jsonb_each(e.active) a where a.value @> to_jsonb(array[_pokemon::text]))) then
		raise exception 'It''s in a battle right now.' using errcode = 'P0001';
	end if;
	select coalesce((settings ->> 'partySize')::int, 6) into _size from public.campaigns where id = p.campaign_id;
	select count(*) into _n from public.campaign_pokemon where trainer_id = _t and location = 'party';
	if _n < _size then
		update public.campaign_pokemon set trainer_id = _t, location = 'party', box = 0, slot = _n, held_from = null, held_note = null where id = _pokemon;
		return 'party';
	end if;
	select coalesce(max(slot) + 1, 0) into _slot from public.campaign_pokemon where trainer_id = _t and location = 'box' and box = 0;
	update public.campaign_pokemon set trainer_id = _t, location = 'box', box = 0, slot = _slot, held_from = null, held_note = null where id = _pokemon;
	return 'box';
end
$$;

-- An NPC holding someone's Pokémon being deleted (e.g. "Delete unused NPCs") must not take the Pokémon with it.
create or replace function companion.keep_held_pokemon() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
	update public.campaign_pokemon set trainer_id = null, location = 'none', box = 0, slot = 0 where trainer_id = old.id and held_from is not null;
	return old;
end
$$;
create trigger keep_held_pokemon before delete on public.campaign_trainers for each row execute function companion.keep_held_pokemon();

-- Clean Up must never delete held Pokémon.
create or replace function public.cleanup_generated_pokemon(_campaign uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare _n int;
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can clean up.' using errcode = '42501';
	end if;
	delete from public.campaign_pokemon p
	where p.campaign_id = _campaign and p.trainer_id is null and p.held_from is null
		and not exists (
			select 1 from public.campaign_encounters e where e.id = p.encounter_id and e.status in ('draft', 'active')
		);
	get diagnostics _n = row_count;
	return _n;
end
$$;

revoke execute on function public.hold_pokemon(uuid, uuid, text) from anon;
revoke execute on function public.release_pokemon(uuid) from anon;
