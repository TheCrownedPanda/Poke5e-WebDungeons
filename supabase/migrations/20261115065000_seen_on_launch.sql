-- Fix: encounters created already live registered nothing as seen (the trigger ran before the Pokémon were inserted).
create or replace function public.create_encounter(_campaign uuid, _encounter jsonb, _pokemon jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
	_id uuid;
	_p jsonb;
	_i int := 0;
begin
	if not companion.is_dm(_campaign) then
		raise exception 'Only the DM can create encounters.' using errcode = '42501';
	end if;
	insert into public.campaign_encounters (campaign_id, kind, title, status, biome, npc_trainer_id, participants, reveal, prize_money, config, created_by)
	values (
		_campaign,
		coalesce(_encounter ->> 'kind', 'wild'),
		coalesce(nullif(trim(_encounter ->> 'title'), ''), 'Wild encounter'),
		coalesce(_encounter ->> 'status', 'draft'),
		nullif(_encounter ->> 'biome', ''),
		nullif(_encounter ->> 'npc_trainer_id', '')::uuid,
		coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(_encounter -> 'participants', '[]'::jsonb)) x), '{}'),
		coalesce(_encounter -> 'reveal', '{"hp": true, "level": true, "moves": false}'::jsonb),
		coalesce((_encounter ->> 'prize_money')::int, 0),
		coalesce(_encounter -> 'config', '{}'::jsonb),
		auth.uid()
	)
	returning id into _id;

	for _p in select value from jsonb_array_elements(coalesce(_pokemon, '[]'::jsonb)) loop
		insert into public.campaign_pokemon (
			id, campaign_id, trainer_id, encounter_id, species_id, level, exp, hp_max, hp_current, attributes, nature, ability_id,
			shiny, nickname, moves, held_item_id, status, location, box, slot, source_ref
		) values (
			coalesce(nullif(_p ->> 'id', '')::uuid, gen_random_uuid()), _campaign,
			nullif(_p ->> 'trainer_id', '')::uuid, _id,
			_p ->> 'species_id', (_p ->> 'level')::int, 0, (_p ->> 'hp_max')::int, (_p ->> 'hp_max')::int,
			_p -> 'attributes', _p ->> 'nature', _p ->> 'ability_id', coalesce((_p ->> 'shiny')::boolean, false),
			nullif(_p ->> 'nickname', ''), coalesce(_p -> 'moves', '[]'::jsonb), nullif(_p ->> 'held_item_id', ''), '{}',
			case when nullif(_p ->> 'trainer_id', '') is null then 'none' else 'party' end, 0, _i,
			nullif(_p ->> 'source_ref', '')
		);
		_i := _i + 1;
	end loop;
	-- Launched straight away: its Pokémon only exist now, so register them as seen for the participants.
	perform companion.mark_encounter_seen(_id);
	return _id;
end
$$;
