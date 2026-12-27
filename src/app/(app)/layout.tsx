import type { ReactNode } from "react";
import { Suspense } from "react";
import { AppSidebar } from "@/components/app-sidebar";
import { CommandPalette } from "@/components/command-palette";
import { ItemArrowKeys } from "@/components/item-arrow-keys";
import { LiveUpdates } from "@/components/live-updates";
import { Separator } from "@/components/ui/separator";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { getViewer, pageMarker } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { attachmentSettings } from "@/server/domain/attachments";
import { untilTomorrow } from "@/server/domain/owner-day";
import { listProjects } from "@/server/domain/queries";
import { env } from "@/server/env";

async function Palette() {
  await getViewer();
  const projects = await listProjects(db());
  return (
    <CommandPalette
      projects={projects.map(({ key, name, ordering }) => ({
        key,
        name,
        ordering,
      }))}
      attachmentSettings={attachmentSettings()}
      ownerName={env().OWNER_NAME}
    />
  );
}

async function Live() {
  await getViewer();
  return (
    <LiveUpdates marker={await pageMarker()} tomorrow={await untilTomorrow()} />
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider>
      <AppSidebar />
      {/* min-w-0 all the way down: flex children otherwise grow to fit their
          widest content, and the whole page scrolls sideways (TT-20). */}
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/80">
          <SidebarTrigger className="-ml-1" />
          <Separator
            orientation="vertical"
            className="mr-1 data-vertical:h-4 data-vertical:self-center"
          />
          <Suspense fallback={<Skeleton className="h-8 w-64" />}>
            <Palette />
          </Suspense>
          <div className="ml-auto">
            <Suspense fallback={<Skeleton className="size-8" />}>
              <Live />
            </Suspense>
            <Suspense>
              <ItemArrowKeys />
            </Suspense>
          </div>
        </header>
        <div className="flex min-w-0 flex-1 flex-col">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
