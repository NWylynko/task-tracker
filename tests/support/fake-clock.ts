import postgres from "postgres";

/**
 * Gives a test's own database a clock the test can set, for what depends on
 * the day. Every connection opened after this finds `now()` here before
 * Postgres's own, so the app's queries run as they are. The clock goes on
 * running from the time it is set to.
 */
export async function installFakeClock(databaseUrl: string) {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
  await sql.unsafe(`
    create schema test_clock;
    create table test_clock.shift as select interval '0' as by;
    create function test_clock.now() returns timestamptz language sql stable
      as 'select pg_catalog.now() + by from test_clock.shift';
    do $$ begin execute format(
      'alter database %I set search_path = test_clock, pg_catalog, public',
      current_database()); end $$;`);
  return {
    /** `at` has an offset: "2026-12-31T23:59:59-05:00". */
    async set(at: string) {
      await sql`update test_clock.shift
        set by = ${at}::text::timestamptz - pg_catalog.now()`;
    },
    close: () => sql.end(),
  };
}
