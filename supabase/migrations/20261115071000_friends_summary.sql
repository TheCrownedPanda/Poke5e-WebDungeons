-- Friends menu: party Pokémon ids (so a trade can ask for one) and trainer icons.
drop function if exists public.campaign_trainer_summaries(uuid);
create or replace function public.campaign_trainer_summaries(_campaign uuid)
returns table (trainer_id uuid, owner_id uuid, name text, level int, party jsonb, full_access boolean, avatar text)
language plpgsql stable security definer set search_path = '' as $$
declare _vis text;
begin
	if not companion.is_member(_campaign) then
		raise exception 'Not a member of this campaign.' using errcode = '42501';
	end if;
	select coalesce(c.settings ->> 'playerVisibility', 'summary') into _vis from public.campaigns c where c.id = _campaign;
	if _vis = 'none' and not companion.is_dm(_campaign) then
		return query select t.id, t.owner_id, t.name, t.level, '[]'::jsonb, true, t.sheet ->> 'avatar'
			from public.campaign_trainers t where t.campaign_id = _campaign and t.owner_id = auth.uid();
		return;
	end if;
	return query
	select t.id, t.owner_id, t.name, t.level,
		coalesce((
			select jsonb_agg(jsonb_build_object('id', p.id, 'speciesId', p.species_id, 'nickname', p.nickname, 'level', p.level, 'shiny', p.shiny) order by p.slot)
			from public.campaign_pokemon p where p.trainer_id = t.id and p.location = 'party'
		), '[]'::jsonb),
		(companion.is_dm(_campaign) or t.owner_id = auth.uid() or _vis = 'full'),
		t.sheet ->> 'avatar'
	from public.campaign_trainers t
	where t.campaign_id = _campaign and t.owner_id is not null;
end
$$;
revoke execute on function public.campaign_trainer_summaries(uuid) from anon;
