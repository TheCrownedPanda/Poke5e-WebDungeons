-- Owner (2026-11-16): "scrap what we have done with the singleplayer/world content". The generated overworld
-- (regions, town / route maps, walking, positions) is replaced by Explore (random paths, see …170500_explore.sql).
drop table if exists public.campaign_region_areas, public.campaign_world_positions, public.campaign_world_state, public.campaign_regions cascade;

do $$
declare f record;
begin
	for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where n.nspname in ('public', 'companion')
			and (p.proname like 'world\_%' or p.proname in ('area_tile', 'zone_point')) loop
		execute 'drop function if exists ' || f.sig || ' cascade';
	end loop;
end $$;
