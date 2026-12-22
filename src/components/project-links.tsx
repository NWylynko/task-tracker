import { FolderGit2Icon, GlobeIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const ICON = "size-3.5 shrink-0";

function OutboundLink({
  href,
  icon,
  children,
}: {
  href: string;
  icon: ReactNode;
  children: string;
}) {
  return (
    <li className="flex min-w-0">
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={href}
        className="flex min-w-0 items-center gap-1 rounded-sm underline-offset-2 hover:text-foreground hover:underline"
      >
        {icon}
        <span className="truncate">{children}</span>
      </a>
    </li>
  );
}

/**
 * A project's GitHub repositories and website (TT-22). Built from the stored
 * names and URL alone; nothing is fetched. Long names truncate, so the list
 * never widens its container (TT-20).
 */
export function ProjectLinks({
  project,
  className,
}: {
  project: { key: string; repos: string[]; website: string | null };
  className?: string;
}) {
  if (project.repos.length === 0 && project.website === null) return null;
  return (
    <ul
      aria-label={`${project.key} links`}
      className={cn(
        "flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground",
        className,
      )}
    >
      {project.repos.map((repo) => (
        <OutboundLink
          key={repo}
          href={`https://github.com/${repo}`}
          icon={
            <FolderGit2Icon className={ICON} role="img" aria-label="GitHub" />
          }
        >
          {repo}
        </OutboundLink>
      ))}
      {project.website !== null ? (
        <OutboundLink
          href={project.website}
          icon={<GlobeIcon className={ICON} role="img" aria-label="Website" />}
        >
          {new URL(project.website).host}
        </OutboundLink>
      ) : null}
    </ul>
  );
}
