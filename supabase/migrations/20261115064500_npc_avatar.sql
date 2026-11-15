-- Battle view also carries the opposing NPC trainer's icon (trainer sprite chosen by archetype).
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
