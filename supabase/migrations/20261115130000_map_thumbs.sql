-- Map gallery: a small preview per map so the DM's picker doesn't download every full-size map picture.
-- source_ref marks maps imported from elsewhere (e.g. "foundry:<sceneId>") so re-running an import updates them.
alter table public.campaign_maps add column if not exists thumb text check (thumb is null or thumb like 'data:image/%');
alter table public.campaign_maps add column if not exists source_ref text;
create unique index if not exists campaign_maps_source_ref on public.campaign_maps (campaign_id, source_ref) where source_ref is not null;
