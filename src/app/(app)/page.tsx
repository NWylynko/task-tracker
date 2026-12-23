import { FolderPlusIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import { StatusIcon } from "@/components/item-meta";
import { ProjectLinks } from "@/components/project-links";
import { STATUS_META } from "@/lib/display";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ITEM_STATUSES } from "@/lib/enums";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { listProjects } from "@/server/domain/queries";

export default function HomePage() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-3 py-6 sm:px-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Projects</h1>
        <CreateProjectDialog
          trigger={
            <Button size="sm" className="gap-1.5">
              <PlusIcon className="size-4" /> New project
            </Button>
          }
        />
      </div>
      <Suspense
        fallback={
          <div className="grid gap-3 sm:grid-cols-2">
            <Skeleton className="h-36" />
            <Skeleton className="h-36" />
          </div>
        }
      >
        <ProjectCards />
      </Suspense>
    </div>
  );
}

async function ProjectCards() {
  await getViewer();
  const projects = await listProjects(db());
  if (projects.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderPlusIcon />
          </EmptyMedia>
          <EmptyTitle>No projects yet</EmptyTitle>
          <EmptyDescription>
            A project groups the tickets for one product. Each gets a short key,
            like APP, used in ticket keys (APP-42).
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <CreateProjectDialog trigger={<Button>Create a project</Button>} />
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {projects.map((project) => (
        // The title's link covers the card; the outbound links sit above it.
        <Card
          key={project.key}
          className="relative h-full transition-shadow hover:ring-foreground/30"
        >
          {/* Not a size container: in some browsers that would make the
              title's link cover only this header. */}
          <CardHeader className="[container-type:normal]">
            <CardTitle>
              <Link
                href={`/projects/${project.key}`}
                className="flex items-baseline gap-2 outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              >
                <span className="min-w-0 wrap-anywhere">{project.name}</span>
                <span className="font-mono text-xs font-normal text-muted-foreground">
                  {project.key}
                </span>
              </Link>
            </CardTitle>
            {project.description ? (
              <CardDescription className="line-clamp-2 wrap-anywhere">
                {project.description}
              </CardDescription>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {ITEM_STATUSES.map((status) => (
                <li
                  key={status}
                  className="flex items-center gap-1.5"
                  title={STATUS_META[status].label}
                >
                  <StatusIcon status={status} className="size-3.5" />
                  <span className="text-muted-foreground">
                    {STATUS_META[status].label}
                  </span>
                  <span className="tabular-nums">{project.counts[status]}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {project.openQuestions > 0 ? (
                <span className="text-amber-700 dark:text-amber-300">
                  {project.openQuestions} open question
                  {project.openQuestions === 1 ? "" : "s"} ·{" "}
                </span>
              ) : null}
              {project.held} on hold
            </p>
            <ProjectLinks
              project={project}
              // Clicks between the links go to the card.
              className="pointer-events-none relative z-10 [&_a]:pointer-events-auto"
            />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
