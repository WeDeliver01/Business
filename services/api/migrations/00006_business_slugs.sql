-- +goose Up
-- A business is addressed in the web app by a readable slug (/b/harbour-and-vine) instead of its
-- id. Slugs are unique across all businesses, compared without case. The API resolves a slug to
-- the id only among the caller's own memberships, so a slug cannot be used to probe others.

ALTER TABLE businesses ADD COLUMN slug text;

-- Existing businesses get a slug from their trading name, or legal name, with company suffixes
-- such as (Pty) Ltd dropped. The Go code applies the same rules to new businesses.
ALTER TABLE businesses NO FORCE ROW LEVEL SECURITY;
WITH base AS (
  SELECT id, created_at,
         coalesce(nullif(left(trim(both '-' from regexp_replace(
           regexp_replace(
             replace(translate(lower(coalesce(nullif(trim(trading_name), ''), legal_name)),
               'áàâäãåçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), '&', ' and '),
             '([^a-z0-9]+(pty|proprietary|ltd|limited|inc|cc|npc|rf))+[^a-z0-9]*$', ''),
           '[^a-z0-9]+', '-', 'g')), 44), ''), 'business') AS s
  FROM businesses
), numbered AS (
  SELECT id, s, row_number() OVER (PARTITION BY trim(both '-' from s) ORDER BY created_at, id) AS n FROM base
)
UPDATE businesses b
SET slug = trim(both '-' from x.s) || CASE WHEN length(trim(both '-' from x.s)) < 3 THEN '-business' ELSE '' END
         || CASE WHEN x.n > 1 THEN '-' || x.n ELSE '' END
FROM numbered x WHERE x.id = b.id;
-- A padded short name can now equal a real one (a1-business); number the repeats.
WITH d AS (SELECT id, slug, row_number() OVER (PARTITION BY slug ORDER BY created_at, id) AS n FROM businesses)
UPDATE businesses b SET slug = d.slug || '-' || (d.n + 100) FROM d WHERE d.id = b.id AND d.n > 1;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;

ALTER TABLE businesses ALTER COLUMN slug SET NOT NULL;
ALTER TABLE businesses ADD CONSTRAINT businesses_slug_format CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,48}[a-z0-9])$');
CREATE UNIQUE INDEX businesses_slug ON businesses (lower(slug));

-- +goose Down
SELECT 'irreversible: restore from the backup taken before upgrading';
