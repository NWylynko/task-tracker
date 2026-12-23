import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { FilterBar } from "@/components/board/filter-bar";
import { ReadyToDeploy } from "@/components/board/ready-to-deploy";
import { StageBoard } from "@/components/board/stage-board";
import { CreateItemDialog } from "@/components/create-item-dialog";
import { ProjectLinks } from "@/components/project-links";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { loadBoardFilters } from "@/lib/board-filters";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { attachmentSettings } from "@/server/domain/attachments";
import { DomainError } from "@/server/domain/errors";
import { allowedMoves } from "@/server/domain/pipeline";
import {
  getProject,
  LIVE_WITHIN_DAYS,
  listLabels,
  listProjects,
  projectBoard,
  searchItems,
} from "@/server/domain/queries";
import { env } from "@/server/env";

export async function generateMetadata({
  params,
}: PageProps<"/projects/[key]">): Promise<Metadata> {
  const { key } = await params;
  return { title: key.toUpperCase() };
}

export default function ProjectPage({
  params,
  searchParams,
}: PageProps<"/projects/[key]">) {
  return (
    <Suspense fallback={<BoardSkeleton />}>
      <Board params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Board({
  params,
  searchParams,
}: Pick<PageProps<"/projects/[key]">, "params" | "searchParams">) {
  const viewer = await getViewer();
  const { key } = await params;
  const filters = await loadBoardFilters(searchParams);
  const tx = db();
  const itemFilters = {
    query: filters.q || undefined,
    type: filters.type.length ? filters.type : undefined,
    priority: filters.priority.length ? filters.priority : undefined,
    labels: filters.label.length ? filters.label : undefined,
    claimed: filters.claim === null ? undefined : filters.claim === "claimed",
    owner: filters.for === null ? undefined : filters.for === "owner",
    hasOpenQuestions: filters.questions || undefined,
  };
  let board;
  try {
    if ((await getProject(tx, key)).ordering === "rank") {
      // A ranked project shows no priorities, so it can't filter by them.
      itemFilters.priority = undefined;
    }
    board = await projectBoard(tx, key, itemFilters, {
      liveWithinDays: filters.live === "all" ? null : LIVE_WITHIN_DAYS,
    });
  } catch (error) {
    if (error instanceof DomainError && error.code === "not_found") notFound();
    throw error;
  }
  const [labels, projects, ready] = await Promise.all([
    listLabels(tx),
    listProjects(tx),
    searchItems(
      tx,
      { ...itemFilters, project: board.project.key, readyToDeploy: true },
      { limit: 100 },
    ),
  ]);
  const total = board.groups.reduce(
    (sum, group) => sum + group.items.length,
    0,
  );
  const showAll = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") showAll.set(name, value);
  }
  showAll.set("live", "all");

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-3 px-3 pt-4 pb-3 sm:px-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex min-w-0 items-baseline gap-2 text-lg font-semibold">
            <span className="min-w-0 truncate" title={board.project.name}>
              {board.project.name}
            </span>
            <span className="shrink-0 font-mono text-sm font-normal text-muted-foreground">
              {board.project.key}
            </span>
          </h1>
          <ProjectLinks project={board.project} className="mt-0.5" />
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {board.held.parked > 0 ? (
            <Link
              href={`/parked?project=${board.project.key}`}
              className="hover:underline"
            >
              {board.held.parked} parked
            </Link>
          ) : null}
          {board.held.canceled > 0 ? (
            <Link
              href={`/canceled?project=${board.project.key}`}
              className="hover:underline"
            >
              {board.held.canceled} canceled
            </Link>
          ) : null}
        </div>
        <CreateItemDialog
          projects={projects.map(({ key: projectKey, name, ordering }) => ({
            key: projectKey,
            name,
            ordering,
          }))}
          attachmentSettings={attachmentSettings()}
          ownerName={env().OWNER_NAME}
          defaultProject={board.project.key}
          trigger={
            <Button size="sm" className="gap-1.5">
              <PlusIcon className="size-4" /> New item
            </Button>
          }
        />
      </div>
      <FilterBar
        labels={labels.map(({ name, color }) => ({ name, color }))}
        ownerName={env().OWNER_NAME}
        ranked={board.order !== null}
      />
      {total === 0 &&
      (filters.q ||
        filters.type.length ||
        (board.order === null && filters.priority.length) ||
        filters.label.length ||
        filters.for) ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          No items match these filters.
        </p>
      ) : null}
      <ReadyToDeploy items={ready.items} total={ready.total} />
      <StageBoard
        showAllHref={`?${showAll.toString()}`}
        order={board.order}
        groups={board.groups.map((group) => ({
          status: group.status,
          meaning: group.meaning,
          hidden: group.hidden,
          items: group.items.map((item) => ({
            ...item,
            moves: allowedMoves(
              {
                key: item.key,
                status: item.status,
                holdKind: item.hold?.kind ?? null,
                claimedBy: item.claim?.agent ?? null,
                owner: item.owner !== null,
                openQuestions: item.openQuestions,
              },
              viewer,
            ),
          })),
        }))}
      />
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="flex flex-col gap-3 p-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-8 w-full max-w-md" />
      {Array.from({ length: 6 }, (_, index) => (
        <Skeleton key={index} className="h-9 w-full" />
      ))}
    </div>
  );
}
