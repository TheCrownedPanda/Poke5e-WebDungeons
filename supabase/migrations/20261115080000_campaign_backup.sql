-- Phase 9: whole-campaign export/import as JSON (DM button). Import re-keys every row, so a backup can be restored
-- into the same campaign (replacing its contents) or copied into another one. Owners are matched by username.

create or replace function public.export_campaign(_campaign uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.campaigns;
begin
	if not companion.is_dm(_campaign) then raise exception 'Only the DM can export a campaign.' using errcode = '42501'; end if;
	select * into c from public.campaigns where id = _campaign;
	return jsonb_build_object(
		'format', 'table-companion-campaign', 'version', 1, 'exportedAt', now(),
		'campaign', jsonb_build_object('name', c.name, 'settings', c.settings),
		'members', coalesce((select jsonb_agg(jsonb_build_object('username', p.username, 'displayName', p.display_name, 'role', m.role))
			from public.campaign_members m join public.profiles p on p.user_id = m.user_id where m.campaign_id = _campaign), '[]'::jsonb),
		'trainers', coalesce((select jsonb_agg(to_jsonb(t) || jsonb_build_object('owner_username', (select username from public.profiles where user_id = t.owner_id)))
			from public.campaign_trainers t where t.campaign_id = _campaign), '[]'::jsonb),
		'pokemon', coalesce((select jsonb_agg(to_jsonb(p)) from public.campaign_pokemon p where p.campaign_id = _campaign), '[]'::jsonb),
		'inventory', coalesce((select jsonb_agg(to_jsonb(i)) from public.campaign_inventory i join public.campaign_trainers t on t.id = i.trainer_id where t.campaign_id = _campaign), '[]'::jsonb),
		'encounters', coalesce((select jsonb_agg(to_jsonb(e)) from public.campaign_encounters e where e.campaign_id = _campaign), '[]'::jsonb),
		'encounterTables', coalesce((select jsonb_agg(to_jsonb(x)) from public.campaign_encounter_tables x where x.campaign_id = _campaign), '[]'::jsonb),
		'shops', coalesce((select jsonb_agg(to_jsonb(s)) from public.campaign_shops s where s.campaign_id = _campaign), '[]'::jsonb)
	);
end
$$;

create or replace function public.import_campaign(_campaign uuid, _data jsonb, _replace boolean default true, _settings boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	tmap jsonb := '{}'::jsonb;  -- old trainer id → new
	emap jsonb := '{}'::jsonb;  -- old encounter id → new
	r jsonb;
	_new uuid;
	_owner uuid;
	_n_t int := 0; _n_p int := 0; _n_e int := 0;
begin
	if not companion.is_dm(_campaign) then raise exception 'Only the DM can import a campaign.' using errcode = '42501'; end if;
	if _data ->> 'format' <> 'table-companion-campaign' then raise exception 'That file is not a Table Companion campaign backup.' using errcode = '22023'; end if;
	perform set_config('companion.bypass_guard', 'on', true);

	if _replace then
		delete from public.campaign_encounters where campaign_id = _campaign;
		delete from public.campaign_pokemon where campaign_id = _campaign;
		delete from public.campaign_trainers where campaign_id = _campaign;
		delete from public.campaign_encounter_tables where campaign_id = _campaign;
		delete from public.campaign_shops where campaign_id = _campaign;
	end if;
	if _settings and _data -> 'campaign' ? 'settings' then
		update public.campaigns set settings = _data -> 'campaign' -> 'settings' where id = _campaign;
	end if;

	for r in select value from jsonb_array_elements(coalesce(_data -> 'trainers', '[]'::jsonb)) loop
		select p.user_id into _owner from public.profiles p join public.campaign_members m on m.user_id = p.user_id and m.campaign_id = _campaign
		where p.username = r ->> 'owner_username';
		insert into public.campaign_trainers (campaign_id, owner_id, name, level, exp, money, sheet, pokedex, source_ref, hp_current, notes, box_names, party_size)
		values (_campaign, _owner, r ->> 'name', (r ->> 'level')::int, (r ->> 'exp')::int, (r ->> 'money')::int, coalesce(r -> 'sheet', '{}'::jsonb),
			coalesce(r -> 'pokedex', '{"seen":[],"caught":[]}'::jsonb), null, (r ->> 'hp_current')::int, coalesce(r ->> 'notes', ''),
			coalesce((select array_agg(x) from jsonb_array_elements_text(r -> 'box_names') x), array['Box 1']), (r ->> 'party_size')::int)
		returning id into _new;
		tmap := tmap || jsonb_build_object(r ->> 'id', _new);
		_n_t := _n_t + 1;
	end loop;

	for r in select value from jsonb_array_elements(coalesce(_data -> 'encounters', '[]'::jsonb)) loop
		insert into public.campaign_encounters (campaign_id, kind, title, status, biome, npc_trainer_id, participants, reveal, prize_money, config, log,
			initiative, turn, round, active, fought, defeated, caught, dc_overrides)
		values (_campaign, r ->> 'kind', r ->> 'title', case when r ->> 'status' = 'active' then 'draft' else r ->> 'status' end, r ->> 'biome',
			(tmap ->> (r ->> 'npc_trainer_id'))::uuid,
			coalesce((select array_agg((tmap ->> x)::uuid) from jsonb_array_elements_text(r -> 'participants') x where tmap ? x), '{}'),
			coalesce(r -> 'reveal', '{}'::jsonb), coalesce((r ->> 'prize_money')::int, 0), coalesce(r -> 'config', '{}'::jsonb), coalesce(r -> 'log', '[]'::jsonb),
			'[]'::jsonb, 0, 0, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb)
		returning id into _new;
		emap := emap || jsonb_build_object(r ->> 'id', _new);
		_n_e := _n_e + 1;
	end loop;

	-- Pokémon: party first per trainer so the party-size check sees a sane order.
	for r in select value from jsonb_array_elements(coalesce(_data -> 'pokemon', '[]'::jsonb)) order by (value ->> 'location') = 'party' desc, (value ->> 'slot')::int loop
		insert into public.campaign_pokemon (campaign_id, trainer_id, encounter_id, species_id, level, exp, hp_max, hp_current, attributes, nature, ability_id,
			shiny, nickname, moves, held_item_id, status, location, box, slot, source_ref)
		values (_campaign, (tmap ->> (r ->> 'trainer_id'))::uuid, (emap ->> (r ->> 'encounter_id'))::uuid, r ->> 'species_id', (r ->> 'level')::int,
			coalesce((r ->> 'exp')::int, 0), (r ->> 'hp_max')::int, (r ->> 'hp_current')::int, r -> 'attributes', r ->> 'nature', r ->> 'ability_id',
			coalesce((r ->> 'shiny')::boolean, false), r ->> 'nickname', coalesce(r -> 'moves', '[]'::jsonb), r ->> 'held_item_id',
			coalesce((select array_agg(x) from jsonb_array_elements_text(r -> 'status') x), '{}'),
			case when (tmap ->> (r ->> 'trainer_id')) is null and r ->> 'trainer_id' is not null then 'none' else r ->> 'location' end,
			coalesce((r ->> 'box')::int, 0), coalesce((r ->> 'slot')::int, 0), r ->> 'source_ref');
		_n_p := _n_p + 1;
	end loop;

	for r in select value from jsonb_array_elements(coalesce(_data -> 'inventory', '[]'::jsonb)) loop
		continue when not tmap ? (r ->> 'trainer_id');
		insert into public.campaign_inventory (trainer_id, item_id, quantity) values ((tmap ->> (r ->> 'trainer_id'))::uuid, r ->> 'item_id', (r ->> 'quantity')::int)
		on conflict (trainer_id, item_id) do update set quantity = excluded.quantity;
	end loop;
	insert into public.campaign_encounter_tables (campaign_id, name, config)
	select _campaign, x ->> 'name', x -> 'config' from jsonb_array_elements(coalesce(_data -> 'encounterTables', '[]'::jsonb)) x;
	insert into public.campaign_shops (campaign_id, name, percent, rows)
	select _campaign, x ->> 'name', coalesce((x ->> 'percent')::int, 100), coalesce(x -> 'rows', '[]'::jsonb) from jsonb_array_elements(coalesce(_data -> 'shops', '[]'::jsonb)) x;

	perform set_config('companion.bypass_guard', 'off', true);
	return jsonb_build_object('trainers', _n_t, 'pokemon', _n_p, 'encounters', _n_e);
end
$$;

revoke execute on function public.export_campaign(uuid) from anon;
revoke execute on function public.import_campaign(uuid, jsonb, boolean, boolean) from anon;
