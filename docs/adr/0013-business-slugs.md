# 0013. Businesses addressed by slug

Status: accepted

## Context

Web addresses named a business by its id (`/b/c87226f9-8d32-491e-8c5a-1086e8291180/finance`). The owner asked for a readable name in the address bar, resolved to the business behind the scenes.

## Decision

- **Every business has a slug,** made from its trading name, or registered name if there is none: lower case, accents dropped, `&` read as `and`, company suffixes such as `(Pty) Ltd` removed (`harbour-and-vine`). Slugs are unique across businesses without regard to case; a second business with the same name gets `-2`, `-3` and so on. Migration 00006 gave existing businesses slugs with the same rules.
- **The id stays the identity.** Every table, foreign key, audit entry and store push address keeps using the id. The slug is only how the web app names the business.
- **The API resolves it.** `{businessID}` in `/api/v1/businesses/{businessID}/...` accepts an id or a slug. A slug is looked up only among the caller's own memberships, then the usual membership check runs on the id. Another business's slug answers 404, exactly like one that does not exist, so slugs cannot be probed. Slugs shaped like an id are refused, so an address never means both.
- **The web app shows only the slug.** Links and redirects use it. An address made with the id, or with the slug in other letter cases, is replaced with the canonical slug address once the business loads.
- **The owner can change it** under Settings, Web address. The new slug must be free and well formed (3 to 50 lower-case letters, digits and hyphens). The app moves to the new address at once.

## Consequences

- Addresses are readable and shareable within the team.
- Changing the slug breaks links saved with the old one; the old slug is not kept as an alias. Old id links keep working.
- Taken slugs are found through the unique index inside a savepoint, because other businesses are invisible under row-level security. Creating a business therefore never reads another tenant's data.
- A slug can reveal a business's name to someone who sees the address. The id never did, but nobody outside the business can open it either way.
