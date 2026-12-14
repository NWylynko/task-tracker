import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import { LabelSettings } from "@/components/settings/label-settings";
import { ProjectSettings } from "@/components/settings/project-settings";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getOwner } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { listLabels, listProjects } from "@/server/domain/queries";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-3 py-6 sm:px-6">
      <h1 className="text-lg font-semibold">Settings</h1>
      <section
        className="flex flex-col gap-3"
        aria-labelledby="settings-projects"
      >
        <div className="flex items-center justify-between">
          <h2 id="settings-projects" className="font-medium">
            Projects
          </h2>
          <CreateProjectDialog
            trigger={
              <Button size="sm" variant="outline" className="gap-1.5">
                <PlusIcon className="size-4" /> New project
              </Button>
            }
          />
        </div>
        <Suspense fallback={<Skeleton className="h-48 w-full" />}>
          <Projects />
        </Suspense>
      </section>
      <section
        className="flex flex-col gap-3"
        aria-labelledby="settings-labels"
      >
        <h2 id="settings-labels" className="font-medium">
          Labels
        </h2>
        <Suspense fallback={<Skeleton className="h-32 w-full" />}>
          <Labels />
        </Suspense>
      </section>
    </div>
  );
}

async function Projects() {
  await getOwner();
  const projects = await listProjects(db(), { includeArchived: true });
  if (projects.length === 0)
    return <p className="text-sm text-muted-foreground">No projects yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      {projects.map((project) => (
        <ProjectSettings
          key={`${project.key}-${project.name}-${project.repos.join(",")}-${String(project.archived)}`}
          project={project}
        />
      ))}
    </div>
  );
}

async function Labels() {
  await getOwner();
  const labels = await listLabels(db());
  return (
    <LabelSettings
      labels={labels.map(({ name, color, items }) => ({ name, color, items }))}
    />
  );
}
