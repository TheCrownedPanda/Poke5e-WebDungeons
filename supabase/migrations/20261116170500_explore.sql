-- Explore (owner, 2026-11-16): a "random area exploring" adventure in the encounter panel, alone or with friends.
-- The party's trainers stand at a fork: left / forward / right, each with a hint. Everyone picks (the leader can just
-- go); what's down the path is rolled by the app (scaled to the party's trainer levels and Pokémon) and stored here:
-- wild Pokémon or a trainer (a live battle that runs itself: initiative, the opponents' turns and the rolls are
-- automatic; XP and prize money are paid out by the Poke5e rules), a shop, a trader, a Pokémon Center or an item.
-- No DM needed; the DM can switch it off (campaign setting "explore").

create table public.campaign_expeditions (
	id uuid primary key default gen_random_uuid(),
	campaign_id uuid not null references public.campaigns (id) on delete cascade,
	leader uuid not null references public.campaign_trainers (id) on delete cascade,
	members uuid[] not null,
	status text not null default 'active' check (status in ('active', 'ended')),
	biome text not null default '',
	step int not null default 0,
	-- the fork ahead: [{ "dir": "left" | "forward" | "right", "hint": "Tall grass rustles…", "kind": "wild" | … }]
	paths jsonb not null default '[]'::jsonb,
	-- who picked which way: { "<trainerId>": "left" }
	votes jsonb not null default '{}'::jsonb,
	-- what's in front of the party now (null = at a fork): { kind, dir, hint, title, done: {}, … }
	event jsonb,
	encounter_id uuid references public.campaign_encounters (id) on delete set null,
	log jsonb not null default '[]'::jsonb,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index on public.campaign_expeditions (campaign_id, status);
alter table public.campaign_expeditions enable row level security;
create policy "expeditions member read" on public.campaign_expeditions for select to authenticated using (companion.is_member(campaign_id));
alter table public.campaign_expeditions replica identity full;
alter publication supabase_realtime add table public.campaign_expeditions;

alter table public.campaign_encounters add column expedition_id uuid references public.campaign_expeditions (id) on delete set null;

-- ---------------------------------------------------------------- helpers
create or replace function companion.explore_on(_campaign uuid) returns boolean
language sql stable security definer set search_path = '' as $$
	select coalesce((select (settings ->> 'explore')::boolean from public.campaigns where id = _campaign), true)
$$;

/** the caller's own trainer on this expedition (null = not on it) */
create or replace function companion.exp_caller(x public.campaign_expeditions) returns uuid
language sql stable security definer set search_path = '' as $$
	select t from unnest(x.members) t where companion.owns_trainer(t) limit 1
$$;

/** most-picked path; ties go to the leader's pick, then left / forward / right */
create or replace function companion.exp_winner(x public.campaign_expeditions) returns text
language sql stable set search_path = '' as $$
	select v.dir from (select value as dir, count(*) as n from jsonb_each_text(x.votes) group by value) v
	order by v.n desc, (v.dir = x.votes ->> x.leader::text) desc, array_position(array['left', 'forward', 'right'], v.dir)
	limit 1
$$;

create or replace function companion.exp_check_paths(_paths jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
	if jsonb_typeof(_paths) <> 'array' or jsonb_array_length(_paths) not between 1 and 3
		or exists (select 1 from jsonb_array_elements(_paths) p where jsonb_typeof(p) <> 'object'
			or coalesce(p ->> 'dir', '') not in ('left', 'forward', 'right')
			or coalesce(p ->> 'kind', '') not in ('wild', 'trainer', 'shop', 'trader', 'center', 'item')
			or length(coalesce(p ->> 'hint', '')) > 120)
		or (select count(distinct p ->> 'dir') from jsonb_array_elements(_paths) p) <> jsonb_array_length(_paths) then
		raise exception 'Bad paths.' using errcode = '22023';
	end if;
end
$$;

/** a rolled Pokémon from the app: a real species, level 1–20, sane HP */
create or replace function companion.exp_check_mon(m jsonb) returns void
language plpgsql stable set search_path = '' as $$
begin
	if jsonb_typeof(m) <> 'object' or not exists (select 1 from public.game_species where id = m ->> 'species_id') then
		raise exception 'Unknown species.' using errcode = 'P0002';
	end if;
	if coalesce((m ->> 'level')::int, 0) not between 1 and 20 or coalesce((m ->> 'hp_max')::int, 0) not between 1 and 999
		or jsonb_typeof(m -> 'attributes') <> 'object' or jsonb_typeof(coalesce(m -> 'moves', '[]'::jsonb)) <> 'array'
		or jsonb_array_length(coalesce(m -> 'moves', '[]'::jsonb)) > 6 then
		raise exception 'Bad Pokémon.' using errcode = '22023';
	end if;
end
$$;

create or replace function companion.exp_add_mon(_campaign uuid, _trainer uuid, _encounter uuid, m jsonb, _location text, _box int, _slot int) returns uuid
language plpgsql security definer set search_path = '' as $$
declare _id uuid;
begin
	insert into public.campaign_pokemon (campaign_id, trainer_id, encounter_id, species_id, level, exp, hp_max, hp_current, attributes, nature,
		ability_id, shiny, moves, status, location, box, slot)
	values (_campaign, _trainer, _encounter, m ->> 'species_id', (m ->> 'level')::int, 0, (m ->> 'hp_max')::int, (m ->> 'hp_max')::int,
		m -> 'attributes', coalesce(m ->> 'nature', 'hardy'), coalesce(m ->> 'ability_id', ''), coalesce((m ->> 'shiny')::boolean, false),
		(select coalesce(jsonb_agg(jsonb_build_object('moveId', x ->> 'moveId', 'ppUsed', 0)), '[]'::jsonb) from jsonb_array_elements(coalesce(m -> 'moves', '[]'::jsonb)) x),
		'{}', _location, _box, _slot)
	returning id into _id;
	return _id;
end
$$;

/** full heal (HP, status, PP) for the party Pokémon of these trainers */
create or replace function companion.exp_heal(_trainers uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare _prev text := coalesce(current_setting('companion.bypass_guard', true), 'off');
begin
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_pokemon set hp_current = hp_max, status = '{}',
		moves = (select coalesce(jsonb_agg(jsonb_set(m, '{ppUsed}', '0'::jsonb) order by o), '[]'::jsonb) from jsonb_array_elements(moves) with ordinality t(m, o))
	where trainer_id = any (_trainers) and location = 'party';
	perform set_config('companion.bypass_guard', _prev, true);
end
$$;

create or replace function companion.exp_log(_id uuid, _line text) returns void
language sql security definer set search_path = '' as $$
	update public.campaign_expeditions set log = log || to_jsonb(_line), updated_at = now() where id = _id
$$;

-- ---------------------------------------------------------------- the party
create or replace function public.expedition_start(_trainer uuid, _biome text, _paths jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	_id uuid;
begin
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or t.owner_id is null or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if not companion.explore_on(t.campaign_id) then raise exception 'Your DM has switched exploring off.' using errcode = 'P0001'; end if;
	if exists (select 1 from public.campaign_expeditions where status = 'active' and _trainer = any (members)) then
		raise exception 'You''re already exploring.' using errcode = 'P0001';
	end if;
	if not exists (select 1 from public.campaign_pokemon where trainer_id = _trainer and location = 'party' and hp_current > 0) then
		raise exception 'You need a healthy Pokémon in your party to go exploring.' using errcode = 'P0001';
	end if;
	perform companion.exp_check_paths(_paths);
	insert into public.campaign_expeditions (campaign_id, leader, members, biome, paths, log)
	values (t.campaign_id, _trainer, array[_trainer], left(coalesce(_biome, ''), 40), _paths, jsonb_build_array(format('%s set off exploring.', t.name)))
	returning id into _id;
	return _id;
end
$$;

create or replace function public.expedition_join(_expedition uuid, _trainer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	t public.campaign_trainers;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or t.owner_id is null or not companion.owns_trainer(_trainer) then raise exception 'Not your trainer.' using errcode = '42501'; end if;
	if x.id is null or x.status <> 'active' or x.campaign_id <> t.campaign_id then raise exception 'That expedition is over.' using errcode = 'P0001'; end if;
	if _trainer = any (x.members) then return; end if;
	if exists (select 1 from public.campaign_expeditions where status = 'active' and _trainer = any (members)) then
		raise exception 'You''re already exploring.' using errcode = 'P0001';
	end if;
	if cardinality(x.members) >= 6 then raise exception 'That party is full (6 trainers).' using errcode = 'P0001'; end if;
	update public.campaign_expeditions set members = members || _trainer, updated_at = now(),
		log = log || to_jsonb(format('%s joined the party.', t.name))
	where id = _expedition;
end
$$;

create or replace function public.expedition_leave(_expedition uuid, _trainer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	_left uuid[];
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if exists (select 1 from public.campaign_encounters where id = x.encounter_id and status = 'active' and _trainer = any (participants)) then
		raise exception 'Finish the battle first.' using errcode = 'P0001';
	end if;
	_left := array_remove(x.members, _trainer);
	update public.campaign_expeditions set
		members = case when cardinality(_left) > 0 then _left else members end,
		leader = case when x.leader = _trainer and cardinality(_left) > 0 then _left[1] else leader end,
		votes = votes - _trainer::text,
		status = case when cardinality(_left) = 0 then 'ended' else status end,
		log = log || to_jsonb(format('%s headed home.', (select name from public.campaign_trainers where id = _trainer))),
		updated_at = now()
	where id = _expedition;
end
$$;

create or replace function public.expedition_vote(_expedition uuid, _trainer uuid, _dir text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x public.campaign_expeditions;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or x.event is not null then raise exception 'There''s no fork to choose at right now.' using errcode = 'P0001'; end if;
	if not exists (select 1 from jsonb_array_elements(x.paths) p where p ->> 'dir' = _dir) then raise exception 'There''s no path that way.' using errcode = 'P0001'; end if;
	update public.campaign_expeditions set votes = votes || jsonb_build_object(_trainer::text, _dir), updated_at = now()
	where id = _expedition returning * into x;
	return jsonb_build_object('votes', x.votes, 'everyone', (select count(*) from jsonb_object_keys(x.votes)) >= cardinality(x.members), 'winner', companion.exp_winner(x));
end
$$;

-- ---------------------------------------------------------------- down the path
-- _event: { kind, title, … } — shop: stock [{ itemId, price }]; trader: offers [{ pokemon }]; item: { itemId, quantity }.
-- _pokemon: the wild Pokémon / the trainer's team (rows like the app's pokemonToRow). _npc: { name, avatar, prize }.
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
	select p into _path from jsonb_array_elements(x.paths) p where p ->> 'dir' = _dir;
	if _path is null then raise exception 'There''s no path that way.' using errcode = 'P0001'; end if;
	if _me <> x.leader then
		if (select count(*) from jsonb_object_keys(x.votes)) < cardinality(x.members) then raise exception 'Waiting for everyone to choose.' using errcode = 'P0001'; end if;
		if companion.exp_winner(x) <> _dir then raise exception 'The party picked another path.' using errcode = 'P0001'; end if;
	end if;
	_kind := _path ->> 'kind';
	if coalesce(_event ->> 'kind', '') <> _kind then raise exception 'That isn''t what''s down this path.' using errcode = '22023'; end if;
	_ev := jsonb_build_object('kind', _kind, 'dir', _dir, 'hint', _path ->> 'hint', 'title', left(coalesce(_event ->> 'title', ''), 120), 'done', '{}'::jsonb);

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
			perform companion.exp_add_mon(x.campaign_id, _npc_id, case when _npc_id is null then _enc end, m, case when _npc_id is null then 'none' else 'party' end, 0, _i);
			_i := _i + 1;
		end loop;
		-- start straight away (as the DM's Start would): the opponents line up, players choose their Pokémon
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
	end if;

	update public.campaign_expeditions set event = _ev, encounter_id = _enc, votes = '{}'::jsonb, paths = '[]'::jsonb, step = step + 1,
		log = log || to_jsonb(format('%s: %s', initcap(_dir), coalesce(nullif(_ev ->> 'title', ''), _kind))), updated_at = now()
	where id = _expedition;
	return jsonb_build_object('encounter', _enc);
end
$$;

-- Done here: on to the next fork. A battle must be over first; the trainer met on the way goes home.
create or replace function public.expedition_next(_expedition uuid, _paths jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	e public.campaign_encounters;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or companion.exp_caller(x) is null then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' then raise exception 'This expedition is over.' using errcode = 'P0001'; end if;
	if x.event is null then return; end if; -- someone else already moved the party on
	perform companion.exp_check_paths(_paths);
	select * into e from public.campaign_encounters where id = x.encounter_id;
	if found and e.status = 'active' then raise exception 'Finish the battle first.' using errcode = 'P0001'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	if found then
		delete from public.campaign_pokemon where encounter_id = e.id and trainer_id is null;
		delete from public.campaign_trainers where id = e.npc_trainer_id and owner_id is null and coalesce((sheet ->> 'expedition')::boolean, false);
	end if;
	perform set_config('companion.bypass_guard', 'off', true);
	update public.campaign_expeditions set event = null, encounter_id = null, paths = _paths, votes = '{}'::jsonb, updated_at = now() where id = _expedition;
end
$$;

-- Pokémon Center: everyone's party is healed (HP, status, PP).
create or replace function public.expedition_heal(_expedition uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.campaign_expeditions;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or companion.exp_caller(x) is null then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or x.event ->> 'kind' <> 'center' then raise exception 'There''s no Pokémon Center here.' using errcode = 'P0001'; end if;
	if coalesce((x.event -> 'done' ->> 'healed')::boolean, false) then return; end if;
	perform companion.exp_heal(x.members);
	update public.campaign_expeditions set event = jsonb_set(event, '{done,healed}', 'true'::jsonb),
		log = log || to_jsonb('Your Pokémon were healed to full health.'::text), updated_at = now()
	where id = _expedition;
end
$$;

create or replace function public.expedition_buy(_expedition uuid, _trainer uuid, _item text, _quantity int) returns int
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	_row jsonb;
	_cost int;
	_money int;
begin
	select * into x from public.campaign_expeditions where id = _expedition;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or x.event ->> 'kind' <> 'shop' then raise exception 'There''s no shop here.' using errcode = 'P0001'; end if;
	select s into _row from jsonb_array_elements(x.event -> 'stock') s where s ->> 'itemId' = _item;
	if _row is null then raise exception 'They don''t sell that.' using errcode = 'P0001'; end if;
	if _quantity is null or _quantity not between 1 and 99 then raise exception 'Buy 1–99.' using errcode = '22023'; end if;
	_cost := (_row ->> 'price')::int * _quantity;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_trainers set money = money - _cost where id = _trainer and money >= _cost returning money into _money;
	if not found then perform set_config('companion.bypass_guard', 'off', true); raise exception 'Not enough money (₽%).', _cost using errcode = 'P0001'; end if;
	insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_trainer, _item, _quantity)
	on conflict (trainer_id, item_id) do update set quantity = least(999, public.campaign_inventory.quantity + excluded.quantity);
	perform set_config('companion.bypass_guard', 'off', true);
	return _money;
end
$$;

-- The trader swaps one of their Pokémon for one of yours (one trade each).
create or replace function public.expedition_trade(_expedition uuid, _trainer uuid, _give uuid, _offer int) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	x public.campaign_expeditions;
	g public.campaign_pokemon;
	_mon jsonb;
	_new uuid;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or x.event ->> 'kind' <> 'trader' then raise exception 'There''s no trader here.' using errcode = 'P0001'; end if;
	if x.event -> 'done' ? _trainer::text then raise exception 'You''ve already traded here.' using errcode = 'P0001'; end if;
	if x.event -> 'taken' @> to_jsonb(_offer) then raise exception 'Someone already took that one.' using errcode = 'P0001'; end if;
	_mon := x.event -> 'offers' -> _offer -> 'pokemon';
	if _mon is null then raise exception 'No such offer.' using errcode = 'P0002'; end if;
	select * into g from public.campaign_pokemon where id = _give and trainer_id = _trainer;
	if not found then raise exception 'That isn''t your Pokémon.' using errcode = '42501'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	delete from public.campaign_pokemon where id = _give;
	_new := companion.exp_add_mon(x.campaign_id, _trainer, null, _mon, g.location, g.box, g.slot);
	update public.campaign_trainers t set pokedex = jsonb_set(coalesce(t.pokedex, '{}'::jsonb), '{caught}',
		(select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(t.pokedex -> 'caught', '[]'::jsonb)) v union select _mon ->> 'species_id') s))
	where t.id = _trainer;
	perform companion.add_seen(_trainer, array[_mon ->> 'species_id']);
	perform set_config('companion.bypass_guard', 'off', true);
	update public.campaign_expeditions set
		event = jsonb_set(jsonb_set(event, '{taken}', (event -> 'taken') || to_jsonb(_offer)), array['done', _trainer::text], 'true'::jsonb),
		log = log || to_jsonb(format('%s traded %s for %s.', (select name from public.campaign_trainers where id = _trainer),
			coalesce(g.nickname, initcap(replace(g.species_id, '-', ' '))), initcap(replace(_mon ->> 'species_id', '-', ' ')))),
		updated_at = now()
	where id = _expedition;
	return _new;
end
$$;

-- Something on the ground: everyone picks up one.
create or replace function public.expedition_claim(_expedition uuid, _trainer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.campaign_expeditions;
begin
	select * into x from public.campaign_expeditions where id = _expedition for update;
	if not found or not companion.owns_trainer(_trainer) or not (_trainer = any (x.members)) then raise exception 'You''re not on this expedition.' using errcode = '42501'; end if;
	if x.status <> 'active' or x.event ->> 'kind' <> 'item' then raise exception 'There''s nothing to pick up.' using errcode = 'P0001'; end if;
	if x.event -> 'done' ? _trainer::text then raise exception 'You already picked yours up.' using errcode = 'P0001'; end if;
	perform set_config('companion.bypass_guard', 'on', true);
	insert into public.campaign_inventory (trainer_id, item_id, quantity) values (_trainer, x.event ->> 'itemId', (x.event ->> 'quantity')::int)
	on conflict (trainer_id, item_id) do update set quantity = least(999, public.campaign_inventory.quantity + excluded.quantity);
	perform set_config('companion.bypass_guard', 'off', true);
	update public.campaign_expeditions set event = jsonb_set(event, array['done', _trainer::text], 'true'::jsonb), updated_at = now() where id = _expedition;
end
$$;

/** the party at a glance: names, avatars, levels and party Pokémon (for the scene and the encounter scaling) */
create or replace function public.expedition_party(_expedition uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare x public.campaign_expeditions;
begin
	select * into x from public.campaign_expeditions where id = _expedition;
	if not found or not (companion.is_member(x.campaign_id)) then raise exception 'You are not in this campaign.' using errcode = '42501'; end if;
	return coalesce((select jsonb_agg(jsonb_build_object('trainerId', t.id, 'name', t.name, 'avatar', t.sheet ->> 'avatar', 'icon', t.sheet ->> 'icon', 'level', t.level,
		'party', coalesce((select jsonb_agg(jsonb_build_object('speciesId', p.species_id, 'level', p.level, 'shiny', p.shiny, 'hp', p.hp_current, 'hpMax', p.hp_max) order by p.slot)
			from public.campaign_pokemon p where p.trainer_id = t.id and p.location = 'party'), '[]'::jsonb)) order by m.ord)
		from unnest(x.members) with ordinality m(id, ord) join public.campaign_trainers t on t.id = m.id), '[]'::jsonb);
end
$$;

-- ---------------------------------------------------------------- battles that run themselves
-- Initiative: anyone without a total gets d20 + DEX modifier, and whoever's turn it is keeps it when Pokémon join.
-- (Runs before keep_turn, which handles Pokémon leaving the order.)
create or replace function companion.auto_initiative() returns trigger
language plpgsql set search_path = '' as $$
declare
	_sorted text[];
	_cur text;
	_pos int;
begin
	if new.expedition_id is null or jsonb_typeof(new.initiative) <> 'array' then return new; end if;
	new.initiative := (select coalesce(jsonb_agg(case when jsonb_typeof(x) = 'object' and (x ->> 'total') is null
			then jsonb_set(x, '{total}', to_jsonb(1 + floor(random() * 20)::int + coalesce(floor(((p.attributes ->> 'dex')::int - 10) / 2.0)::int, 0)))
			else x end order by ord), '[]'::jsonb)
		from jsonb_array_elements(new.initiative) with ordinality t(x, ord)
		left join public.campaign_pokemon p on jsonb_typeof(x) = 'object' and p.id::text = x ->> 'pokemonId');
	if tg_op = 'UPDATE' and old.round > 0 and new.turn is not distinct from old.turn and new.round is not distinct from old.round then
		_sorted := companion.initiative_sorted(old.initiative);
		if old.turn < cardinality(_sorted) then
			_cur := _sorted[old.turn + 1];
			_pos := array_position(companion.initiative_sorted(new.initiative), _cur);
			if _pos is not null then new.turn := _pos - 1; end if;
		end if;
	end if;
	return new;
end
$$;
create trigger auto_initiative before insert or update of initiative on public.campaign_encounters
	for each row execute function companion.auto_initiative();

-- Opponents' moves land on anyone's Pokémon (the auto opponent acts for the whole party).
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

-- The opponent's turn, played by whichever party member's app gets there first (the rest are turned away because
-- the turn has moved on): spend the move's PP, land the hits, log it, next turn.
-- _hits: [{ target, amount, note? }] (recoil on itself included).
create or replace function public.auto_foe_turn(_encounter uuid, _round int, _turn int, _actor uuid, _move text, _hits jsonb, _note text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
	e public.campaign_encounters;
	_order text[];
	_idx int;
	_n int;
	h jsonb;
	_first boolean := true;
begin
	select * into e from public.campaign_encounters where id = _encounter for update;
	if not found or e.expedition_id is null then raise exception 'Only exploring battles play themselves.' using errcode = 'P0001'; end if;
	if not exists (select 1 from unnest(e.participants) t where companion.owns_trainer(t)) then raise exception 'You''re not in this battle.' using errcode = '42501'; end if;
	if e.status <> 'active' or e.round <> _round or e.turn <> _turn then return false; end if;
	_order := companion.initiative_sorted(e.initiative);
	if e.turn >= cardinality(_order) or _order[e.turn + 1] <> _actor::text
		or not exists (select 1 from jsonb_array_elements(e.initiative) x where x ->> 'pokemonId' = _actor::text and x ->> 'side' = 'enemy') then
		return false;
	end if;
	perform set_config('companion.bypass_guard', 'on', true);
	if _move is not null then
		update public.campaign_pokemon set moves = (select coalesce(jsonb_agg(case when m ->> 'moveId' = _move
			then jsonb_set(m, '{ppUsed}', to_jsonb(coalesce((m ->> 'ppUsed')::int, 0) + 1)) else m end order by o), '[]'::jsonb)
			from jsonb_array_elements(moves) with ordinality t(m, o))
		where id = _actor;
	end if;
	if jsonb_array_length(coalesce(_hits, '[]'::jsonb)) = 0 then
		update public.campaign_encounters set log = log || to_jsonb(left(coalesce(_note, '…'), 300)) where id = _encounter;
	end if;
	perform set_config('companion.auto_act', 'on', true);
	for h in select value from jsonb_array_elements(coalesce(_hits, '[]'::jsonb)) loop
		perform public.encounter_damage(_encounter, (h ->> 'target')::uuid, least(999, greatest(0, coalesce((h ->> 'amount')::int, 0))),
			left(case when _first then _note else h ->> 'note' end, 300));
		_first := false;
	end loop;
	perform set_config('companion.auto_act', 'off', true);
	perform set_config('companion.bypass_guard', 'off', true);
	-- next turn, unless it already moved (the attacker fainted from recoil)
	select * into e from public.campaign_encounters where id = _encounter;
	_order := companion.initiative_sorted(e.initiative);
	_n := cardinality(_order);
	_idx := array_position(_order, _actor::text);
	if e.status = 'active' and _idx is not null and e.turn = _idx - 1 then
		update public.campaign_encounters set
			turn = case when _idx >= _n then 0 else _idx end,
			round = case when _idx >= _n then round + 1 else round end
		where id = _encounter;
	end if;
	return true;
end
$$;

-- The end of an exploring battle, by the rules and without the DM: when every opponent is down or caught (win:
-- Poke5e XP = 200 × level × SR for each defeated / caught opponent, split evenly between the Pokémon that fought,
-- and a trainer's prize money split between the players), when every player's party is down (the party blacks out,
-- is healed at a Pokémon Center and the expedition ends), or when a player runs from a wild battle.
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
	elsif _outcome = 'lost' then
		perform companion.exp_heal(e.participants);
	end if;
	perform set_config('companion.bypass_guard', 'off', true);
	_result := jsonb_build_object('outcome', _outcome, 'xp', _xp, 'xpEach', _each, 'pokemon', cardinality(coalesce(_mons, '{}')), 'money', _money);
	update public.campaign_encounters set status = 'ended',
		log = log || to_jsonb(case _outcome
			when 'won' then format('You won! %s XP for each Pokémon that fought%s.', _each, case when _money > 0 then format(' and ₽%s each', _money) else '' end)
			when 'lost' then 'You''re out of usable Pokémon… you blacked out and hurried back to a Pokémon Center.'
			else 'Got away safely!' end)
	where id = _encounter;
	update public.campaign_expeditions set event = jsonb_set(event, '{result}', _result),
		status = case when _outcome = 'lost' then 'ended' else status end,
		log = log || to_jsonb(case _outcome when 'won' then format('Won the battle (%s XP each).', _each) when 'lost' then 'Blacked out. The expedition is over.' else 'Ran away.' end),
		updated_at = now()
	where id = e.expedition_id and encounter_id = e.id;
	return _result;
end
$$;

-- Battle view: in exploring battles the party's apps play the opponents, so they get the opponents' stats and moves.
create or replace function public.encounter_view(_encounter uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
	e public.campaign_encounters := companion.encounter_watch(_encounter);
	_dm boolean := companion.is_dm(e.campaign_id);
	_auto boolean := e.expedition_id is not null;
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
				'ai', case when _auto then jsonb_build_object('level', p.level, 'attributes', p.attributes, 'moves', p.moves) end,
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
					'level', p.level, 'hp', jsonb_build_object('current', p.hp_current, 'max', p.hp_max), 'dex', (p.attributes ->> 'dex')::int,
					'attributes', case when _auto then p.attributes end) order by x.ord)
					from jsonb_array_elements_text(coalesce(e.active -> t.id::text, '[]'::jsonb)) with ordinality x(id, ord)
					join public.campaign_pokemon p on p.id = x.id::uuid), '[]'::jsonb)
			))
			from public.campaign_trainers t where t.id = any (e.participants)
		), '[]'::jsonb)
	);
end
$$;

revoke execute on function public.expedition_start(uuid, text, jsonb) from anon;
revoke execute on function public.expedition_join(uuid, uuid) from anon;
revoke execute on function public.expedition_leave(uuid, uuid) from anon;
revoke execute on function public.expedition_vote(uuid, uuid, text) from anon;
revoke execute on function public.expedition_go(uuid, text, jsonb, jsonb, jsonb) from anon;
revoke execute on function public.expedition_next(uuid, jsonb) from anon;
revoke execute on function public.expedition_heal(uuid) from anon;
revoke execute on function public.expedition_buy(uuid, uuid, text, int) from anon;
revoke execute on function public.expedition_trade(uuid, uuid, uuid, int) from anon;
revoke execute on function public.expedition_claim(uuid, uuid) from anon;
revoke execute on function public.expedition_party(uuid) from anon;
revoke execute on function public.auto_foe_turn(uuid, int, int, uuid, text, jsonb, text) from anon;
revoke execute on function public.auto_end(uuid, boolean) from anon;
