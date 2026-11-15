-- Foundry import (DM only). Safe to re-run: trainers and Pokémon are matched by source_ref = 'foundry:<actorId>'
-- and updated in place instead of duplicated. The bag of an imported trainer is replaced by the imported one.
-- _players: [{ ownerId|null, trainer: {foundryId, name, level, exp, money, hpCurrent, sheet, inventory:[{itemId,quantity}]} | null,
--              pokemon: [{foundryId, speciesId, nickname, level, hpMax, hpCurrent, attributes, nature, abilityId, moves, shiny, heldItemId, location}] }]
create or replace function public.import_foundry(_campaign uuid, _players jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
	pl jsonb;
	t jsonb;
	p jsonb;
	_trainer uuid;
	_created int := 0;
	_updated int := 0;
	_party int;
	_box int;
	_ref text;
begin
	if not companion.is_dm(_campaign) then raise exception 'Only the DM can import.' using errcode = '42501'; end if;
	perform set_config('companion.bypass_guard', 'on', true);

	for pl in select value from jsonb_array_elements(coalesce(_players, '[]'::jsonb)) loop
		t := pl -> 'trainer';
		_trainer := null;
		if t is not null and t <> 'null'::jsonb then
			_ref := 'foundry:' || (t ->> 'foundryId');
			select id into _trainer from public.campaign_trainers where campaign_id = _campaign and source_ref = _ref;
			if _trainer is null then
				insert into public.campaign_trainers (campaign_id, owner_id, name, level, exp, money, hp_current, sheet, source_ref)
				values (_campaign, nullif(pl ->> 'ownerId', '')::uuid, t ->> 'name', (t ->> 'level')::int, (t ->> 'exp')::int,
					(t ->> 'money')::int, (t ->> 'hpCurrent')::int, coalesce(t -> 'sheet', '{}'::jsonb), _ref)
				returning id into _trainer;
				_created := _created + 1;
			else
				update public.campaign_trainers set owner_id = nullif(pl ->> 'ownerId', '')::uuid, name = t ->> 'name', level = (t ->> 'level')::int,
					exp = (t ->> 'exp')::int, money = (t ->> 'money')::int, hp_current = (t ->> 'hpCurrent')::int, sheet = coalesce(t -> 'sheet', '{}'::jsonb)
				where id = _trainer;
				_updated := _updated + 1;
			end if;
			delete from public.campaign_inventory where trainer_id = _trainer;
			insert into public.campaign_inventory (trainer_id, item_id, quantity)
			select _trainer, i ->> 'itemId', sum((i ->> 'quantity')::int) from jsonb_array_elements(coalesce(t -> 'inventory', '[]'::jsonb)) i
			group by i ->> 'itemId';
		end if;

		-- Park this player's imported Pokémon first so the party-size check never sees a half-applied layout.
		update public.campaign_pokemon set location = 'none'
		where campaign_id = _campaign and source_ref = any (
			select 'foundry:' || (x ->> 'foundryId') from jsonb_array_elements(coalesce(pl -> 'pokemon', '[]'::jsonb)) x);
		_party := 0;
		_box := 0;
		for p in select value from jsonb_array_elements(coalesce(pl -> 'pokemon', '[]'::jsonb)) loop
			continue when p ->> 'speciesId' is null;
			_ref := 'foundry:' || (p ->> 'foundryId');
			if exists (select 1 from public.campaign_pokemon where campaign_id = _campaign and source_ref = _ref) then
				update public.campaign_pokemon set trainer_id = _trainer, species_id = p ->> 'speciesId', nickname = nullif(p ->> 'nickname', ''),
					level = (p ->> 'level')::int, hp_max = (p ->> 'hpMax')::int, hp_current = (p ->> 'hpCurrent')::int, attributes = p -> 'attributes',
					nature = coalesce(nullif(p ->> 'nature', ''), 'Hardy'), ability_id = coalesce(p ->> 'abilityId', ''), moves = coalesce(p -> 'moves', '[]'::jsonb),
					shiny = coalesce((p ->> 'shiny')::boolean, false), held_item_id = nullif(p ->> 'heldItemId', ''),
					location = case when _trainer is null then 'none' else p ->> 'location' end,
					box = 0, slot = case when p ->> 'location' = 'party' then _party else _box end
				where campaign_id = _campaign and source_ref = _ref;
				_updated := _updated + 1;
			else
				insert into public.campaign_pokemon (campaign_id, trainer_id, species_id, nickname, level, exp, hp_max, hp_current, attributes, nature,
					ability_id, moves, shiny, held_item_id, status, location, box, slot, source_ref)
				values (_campaign, _trainer, p ->> 'speciesId', nullif(p ->> 'nickname', ''), (p ->> 'level')::int, 0, (p ->> 'hpMax')::int,
					(p ->> 'hpCurrent')::int, p -> 'attributes', coalesce(nullif(p ->> 'nature', ''), 'Hardy'), coalesce(p ->> 'abilityId', ''),
					coalesce(p -> 'moves', '[]'::jsonb), coalesce((p ->> 'shiny')::boolean, false), nullif(p ->> 'heldItemId', ''), '{}',
					case when _trainer is null then 'none' else p ->> 'location' end, 0,
					case when p ->> 'location' = 'party' then _party else _box end, _ref);
				_created := _created + 1;
			end if;
			if p ->> 'location' = 'party' then _party := _party + 1; else _box := _box + 1; end if;
		end loop;

		-- Their owned Pokémon count as seen and caught.
		if _trainer is not null then
			update public.campaign_trainers tr set pokedex = jsonb_build_object(
				'seen', (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(tr.pokedex -> 'seen', '[]'::jsonb)) x union select species_id from public.campaign_pokemon where trainer_id = _trainer) s),
				'caught', (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (select jsonb_array_elements_text(coalesce(tr.pokedex -> 'caught', '[]'::jsonb)) x union select species_id from public.campaign_pokemon where trainer_id = _trainer) s)
			) || (coalesce(tr.pokedex, '{}'::jsonb) - 'seen' - 'caught')
			where tr.id = _trainer;
		end if;
	end loop;

	perform set_config('companion.bypass_guard', 'off', true);
	return jsonb_build_object('created', _created, 'updated', _updated);
end
$$;
revoke execute on function public.import_foundry(uuid, jsonb) from anon;
