import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import {
  AgentConnections,
  ApproveAgent,
} from "@/components/settings/agent-settings";
import { LabelSettings } from "@/components/settings/label-settings";
import { ProjectSettings } from "@/components/settings/project-settings";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { commitUrl, currentBuild } from "@/lib/build-info";
import { listConnections } from "@/server/auth/agents/connections";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { agentsByConnection } from "@/server/domain/agent-history";
import { listLabels, listProjects } from "@/server/domain/queries";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-3 py-6 sm:px-6">
      <h1 className="text-lg font-semibold">Settings</h1>
      <section
        id="agents"
        className="flex scroll-mt-4 flex-col gap-3"
        aria-labelledby="settings-agents"
      >
        <h2 id="settings-agents" className="font-medium">
          Agents
        </h2>
        <ApproveAgent />
        <Suspense fallback={<Skeleton className="h-24 w-full" />}>
          <Connections />
        </Suspense>
      </section>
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
      <section
        className="flex flex-col gap-3"
        aria-labelledby="settings-version"
      >
        <h2 id="settings-version" className="font-medium">
          Version
        </h2>
        <Version />
      </section>
    </div>
  );
}

/** The running build, inlined at build time (no request data needed). */
function Version() {
  const build = currentBuild();
  const url = commitUrl(build);
  return (
    <p className="text-sm text-muted-foreground">
      Running{" "}
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-foreground underline underline-offset-4"
        >
          {build.version}
        </a>
      ) : (
        <span className="font-mono text-foreground">{build.version}</span>
      )}
      {build.builtAt && (
        <>
          , built{" "}
          <time dateTime={build.builtAt}>
            {build.builtAt.slice(0, 16).replace("T", " ")} UTC
          </time>
        </>
      )}
      .
    </p>
  );
}

async function Projects() {
  await getViewer();
  const projects = await listProjects(db(), { includeArchived: true });
  if (projects.length === 0)
    return <p className="text-sm text-muted-foreground">No projects yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      {projects.map((project) => (
        <ProjectSettings
          key={`${project.key}-${project.name}-${project.repos.join(",")}-${project.website ?? ""}-${project.ordering}-${String(project.archived)}`}
          project={project}
        />
      ))}
    </div>
  );
}

async function Labels() {
  await getViewer();
  const labels = await listLabels(db());
  return (
    <LabelSettings
      labels={labels.map(({ name, color, items }) => ({ name, color, items }))}
    />
  );
}

async function Connections() {
  await getViewer();
  const connections = await listConnections();
  const agents = await agentsByConnection(
    db(),
    connections.map((connection) => connection.id),
  );
  return (
    <AgentConnections
      connections={connections.map((connection) => ({
        ...connection,
        approvedAt: connection.approvedAt.toISOString(),
        lastUsedAt: connection.lastUsedAt?.toISOString() ?? null,
        agents: (agents.get(connection.id) ?? []).map((agent) => ({
          ...agent,
          firstSeen: agent.firstSeen.toISOString(),
          lastSeen: agent.lastSeen.toISOString(),
        })),
      }))}
    />
  );
}
