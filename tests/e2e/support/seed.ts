import postgres from "postgres";
import { DATABASE_URL } from "./settings";

/**
 * Inserts a project with one item and its work records straight into the
 * e2e database, for layouts that would take many UI steps (or an agent) to
 * build: long repo lists and lots of PRs.
 */
export async function seedProjectWithWork(options: {
  key: string;
  name: string;
  repos: string[];
  website?: string;
  title: string;
  prs: number[];
  /** The first item's stage (default in_pr). */
  status?: "in_progress" | "in_pr" | "in_review";
  /** External links on the first item (url, optional title). */
  links?: { url: string; title?: string }[];
  /** A second, unclaimed in_progress row (shows the "unclaimed" badge). */
  unclaimed?: { title: string; prs: number[] };
}) {
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  try {
    const [project] = await sql<{ id: string }[]>`
      insert into projects (id, key, name, repos, website, next_number)
      values (gen_random_uuid(), ${options.key}, ${options.name}, ${options.repos}, ${options.website ?? null}, 3)
      returning id`;
    if (!project) throw new Error("project insert returned no row");
    const rows: {
      number: number;
      status: string;
      title: string;
      prs: number[];
    }[] = [
      {
        number: 1,
        status: options.status ?? "in_pr",
        title: options.title,
        prs: options.prs,
      },
    ];
    if (options.unclaimed) {
      rows.push({ number: 2, status: "in_progress", ...options.unclaimed });
    }
    for (const row of rows) {
      const [item] = await sql<{ id: string }[]>`
        insert into items (id, project_id, number, title, type, status, created_by_kind, created_by_name)
        values (gen_random_uuid(), ${project.id}, ${row.number}, ${row.title}, 'feature', ${row.status}, 'owner', 'Owner')
        returning id`;
      if (!item) throw new Error("item insert returned no row");
      if (row.number === 1) {
        for (const link of options.links ?? []) {
          await sql`
            insert into item_links (id, item_id, url, title, added_by_kind, added_by_name)
            values (gen_random_uuid(), ${item.id}, ${link.url}, ${link.title ?? null}, 'owner', 'Owner')`;
        }
      }
      for (const [index, number] of row.prs.entries()) {
        const repo = options.repos[index % options.repos.length] ?? "acme/web";
        await sql`
          insert into work_records (id, item_id, repo, branch, pr_number, pr_url, pr_title, state, created_by_name)
          values (gen_random_uuid(), ${item.id}, ${repo}, ${`feat/${options.key.toLowerCase()}-a-rather-long-branch-name-${String(number)}`},
                  ${number}, ${`https://github.com/${repo}/pull/${String(number)}`},
                  ${`A pull request with a long title, number ${String(number)}`}, 'open', 'fixer-2')`;
      }
    }
    return `${options.key}-1`;
  } finally {
    await sql.end();
  }
}
