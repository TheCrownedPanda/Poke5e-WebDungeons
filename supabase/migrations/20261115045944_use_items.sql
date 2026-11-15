-- Players use items from their bag: the quantity goes down automatically. Medicine can target one of their Pokémon:
-- HP restored (the player rolls the item's dice at the table and enters the total; capped at max HP) and statuses cured.
-- Every use lands in the DM's change log like any other change.
create or replace function public.use_item(
	_trainer uuid, _item text, _target uuid default null, _heal int default 0, _cure text[] default '{}', _revive boolean default false
) returns int
language plpgsql security definer set search_path = '' as $$
declare
	t public.campaign_trainers;
	p public.campaign_pokemon;
	_qty int;
begin
	select * into t from public.campaign_trainers where id = _trainer;
	if not found or not (t.owner_id = auth.uid() or companion.is_dm(t.campaign_id)) then
		raise exception 'Not your bag.' using errcode = '42501';
	end if;
	select quantity into _qty from public.campaign_inventory where trainer_id = _trainer and item_id = _item for update;
	if coalesce(_qty, 0) < 1 then raise exception 'You don''t have any of those.' using errcode = 'P0001'; end if;

	if _target is not null then
		select * into p from public.campaign_pokemon where id = _target for update;
		if not found or p.trainer_id is distinct from _trainer then raise exception 'Use it on one of your own Pokémon.' using errcode = '42501'; end if;
		if p.hp_current = 0 and not _revive and coalesce(_heal, 0) > 0 then
			raise exception '% has fainted; it needs a Revive.', coalesce(p.nickname, initcap(p.species_id)) using errcode = 'P0001';
		end if;
		if _revive and p.hp_current > 0 then
			raise exception '% hasn''t fainted.', coalesce(p.nickname, initcap(p.species_id)) using errcode = 'P0001';
		end if;
		update public.campaign_pokemon set
			hp_current = least(hp_max, hp_current + greatest(0, coalesce(_heal, 0))),
			status = case when '*' = any (coalesce(_cure, '{}')) then '{}'
				else array(select s from unnest(status) s where not s = any (coalesce(_cure, '{}'))) end
		where id = _target;
	end if;

	perform set_config('companion.bypass_guard', 'on', true);
	if _qty = 1 then delete from public.campaign_inventory where trainer_id = _trainer and item_id = _item;
	else update public.campaign_inventory set quantity = quantity - 1 where trainer_id = _trainer and item_id = _item; end if;
	perform set_config('companion.bypass_guard', 'off', true);
	return _qty - 1;
end
$$;
revoke execute on function public.use_item(uuid, text, uuid, int, text[], boolean) from anon;
