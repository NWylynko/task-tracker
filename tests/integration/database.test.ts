import { describe, expect, it } from "vitest";
import { setupTestDatabase } from "../support/db";

const database = setupTestDatabase();

describe("migrations", () => {
  it("creates the tracker tables and the pg_trgm extension", async () => {
    const tables = await database.sql<{ table_name: string }[]>`
      select table_name from information_schema.tables
      where table_schema = 'public' order by table_name`;
    expect(tables.map((row) => row.table_name)).toEqual(
      expect.arrayContaining([
        "projects",
        "items",
        "questions",
        "work_records",
        "activity",
      ]),
    );
    const extensions =
      await database.sql`select 1 from pg_extension where extname = 'pg_trgm'`;
    expect(extensions).toHaveLength(1);
  });
});
