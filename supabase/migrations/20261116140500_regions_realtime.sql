-- Players' World view also listens for edits to the open region; without the table in the realtime publication that
-- listener made the whole subscription fail, so position updates never arrived live.
alter publication supabase_realtime add table public.campaign_regions;
