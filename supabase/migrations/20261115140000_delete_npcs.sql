-- Owner request: delete NPC trainers that aren't needed any more. Only NPCs (no owner) can be deleted this way, and
-- never one that a prepared or live encounter still uses. Their Pokémon, bag and map tokens go with them (cascade);
-- finished encounters keep their log but lose the link to the NPC.
--   _ids given: delete those NPCs (skipping any still in use)
--   _ids null:  delete every unused NPC in the campaign
-- Returns how many were deleted.
create or replace function public.delete_npcs(_campaign uuid, _ids uuid[] default null) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
	if not companion.is_dm(_campaign) then raise exception 'Only the DM can delete NPCs.' using errcode = '42501'; end if;
	with gone as (
		delete from public.campaign_trainers t
		where t.campaign_id = _campaign and t.owner_id is null
			and (_ids is null or t.id = any (_ids))
			and not exists (select 1 from public.campaign_encounters e where e.npc_trainer_id = t.id and e.status in ('draft', 'active'))
		returning 1)
	select count(*) into n from gone;
	return n;
end
$$;
revoke execute on function public.delete_npcs(uuid, uuid[]) from anon;

-- Which NPCs are still needed (for the console to show "in use").
create or replace function public.npcs_in_use(_campaign uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
	select coalesce(array_agg(distinct e.npc_trainer_id), '{}') from public.campaign_encounters e
	where e.campaign_id = _campaign and e.npc_trainer_id is not null and e.status in ('draft', 'active') and companion.is_dm(_campaign)
$$;
revoke execute on function public.npcs_in_use(uuid) from anon;
