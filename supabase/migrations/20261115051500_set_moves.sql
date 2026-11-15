-- Owner request: players can change their Pokémon's moves from its summary (party or PC), not only on level-up.
-- Allowed: any move the species learns at its current level or lower (start + level moves), or a move it already knows
-- (e.g. learned before evolving). At most 4. PP already spent on a kept move stays spent. Every change is in the DM's log.
create or replace function public.set_moves(_pokemon uuid, _moves text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
	p public.campaign_pokemon;
	_known text[];
	_allowed text[];
	_m text;
begin
	select * into p from public.campaign_pokemon where id = _pokemon for update;
	if not found then raise exception 'No such Pokémon.' using errcode = 'P0002'; end if;
	if not (companion.is_dm(p.campaign_id) or companion.owns_trainer(p.trainer_id)) then
		raise exception 'Not your Pokémon.' using errcode = '42501';
	end if;
	if coalesce(array_length(_moves, 1), 0) > 4 then raise exception 'A Pokémon can know at most 4 moves.' using errcode = 'P0001'; end if;
	if coalesce(array_length(_moves, 1), 0) = 0 then raise exception 'A Pokémon needs at least one move.' using errcode = 'P0001'; end if;
	if (select count(distinct x) from unnest(_moves) x) <> array_length(_moves, 1) then raise exception 'Each move only once.' using errcode = 'P0001'; end if;
	_known := companion.move_ids(p.moves);
	_allowed := companion.learnable_at(p.species_id, p.level);
	if not companion.is_dm(p.campaign_id) then
		foreach _m in array _moves loop
			if not (_m = any (_known) or _m = any (_allowed)) then
				raise exception '% can''t learn % at level %.', initcap(replace(p.species_id, '-', ' ')), _m, p.level using errcode = 'P0001';
			end if;
		end loop;
	end if;
	perform set_config('companion.bypass_guard', 'on', true);
	update public.campaign_pokemon set moves = (
		select jsonb_agg(jsonb_build_object('moveId', m, 'ppUsed', coalesce(
			(select (o ->> 'ppUsed')::int from jsonb_array_elements(p.moves) o where o ->> 'moveId' = m), 0)) order by ord)
		from unnest(_moves) with ordinality as u(m, ord)
	) where id = _pokemon;
	perform set_config('companion.bypass_guard', 'off', true);
end
$$;
revoke execute on function public.set_moves(uuid, text[]) from anon;
