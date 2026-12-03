-- Google Search Console, one row per day per search, pulled once a day by the
-- sweeper (src/lib/search-console.ts). Search Console keeps 16 months and
-- answers slowly, so the portal reads this copy rather than asking Google on
-- every dashboard load. Queries are what people typed into Google; nothing in
-- here identifies anybody.
CREATE TABLE search_console_daily (
  day         TEXT NOT NULL,
  query       TEXT NOT NULL,
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  position    REAL,
  PRIMARY KEY (day, query)
);
