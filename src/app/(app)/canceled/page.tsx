import type { Metadata } from "next";
import { Suspense } from "react";
import { HeldList } from "@/components/held/held-list";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Canceled" };

export default function CanceledPage({ searchParams }: PageProps<"/canceled">) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-3 py-6 sm:px-6">
      <div>
        <h1 className="text-lg font-semibold">Canceled</h1>
        <p className="text-sm text-muted-foreground">
          Won&apos;t be done. Lifting a cancel puts the ticket back on the board
          in the same stage.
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
}: Pick<PageProps<"/canceled">, "searchParams">) {
  const { project } = await searchParams;
  return (
    <HeldList
      kind="canceled"
      project={typeof project === "string" ? project : undefined}
    />
  );
}
