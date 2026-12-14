import type { Metadata } from "next";
import { Suspense } from "react";
import { HeldList } from "@/components/held/held-list";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Parked" };

export default function ParkedPage({ searchParams }: PageProps<"/parked">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-3 py-6 sm:px-6">
      <div>
        <h1 className="text-lg font-semibold">Parked</h1>
        <p className="text-sm text-muted-foreground">
          On hold for now. Each keeps its stage; unparking puts it back on the
          board.
        </p>
      </div>
      <Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <List searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function List({
  searchParams,
}: Pick<PageProps<"/parked">, "searchParams">) {
  const { project } = await searchParams;
  return (
    <HeldList
      kind="parked"
      project={typeof project === "string" ? project : undefined}
    />
  );
}
