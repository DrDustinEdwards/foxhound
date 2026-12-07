-- expand: media gains the decorative flag and the rights fields site-api keeps (site-api MEDIA_LIBRARY_RIGHTS_SQL). Additive, with defaults.
ALTER TABLE media ADD COLUMN decorative INTEGER NOT NULL DEFAULT false;
ALTER TABLE media ADD COLUMN copyright TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN license_url TEXT;
ALTER TABLE media ADD COLUMN acquire_license_url TEXT;
