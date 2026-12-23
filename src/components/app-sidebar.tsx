import {
  ActivityIcon,
  HandIcon,
  InboxIcon,
  PauseCircleIcon,
  PlusIcon,
  SettingsIcon,
  XCircleIcon,
} from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { CreateProjectDialog } from "@/components/create-project-dialog";
import { NavLink } from "@/components/nav-links";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarRail,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import {
  inboxCount,
  inProgressCount,
  listProjects,
  manualCount,
} from "@/server/domain/queries";

async function InboxLink() {
  await getViewer();
  const total = await inboxCount(db());
  return (
    <NavLink
      href="/inbox"
      icon={<InboxIcon />}
      badge={total > 0 ? total : null}
    >
      Inbox
    </NavLink>
  );
}

async function InProgressLink() {
  await getViewer();
  const total = await inProgressCount(db());
  return (
    <NavLink
      href="/in-progress"
      icon={<ActivityIcon />}
      badge={total > 0 ? total : null}
    >
      In progress
    </NavLink>
  );
}

async function ManualLink() {
  await getViewer();
  const total = await manualCount(db());
  return (
    <NavLink
      href="/manual"
      icon={<HandIcon />}
      badge={total > 0 ? total : null}
    >
      Manual
    </NavLink>
  );
}

async function ProjectLinks() {
  await getViewer();
  const projects = await listProjects(db());
  if (projects.length === 0) {
    return (
      <p className="px-2 py-1 text-xs text-muted-foreground">
        No projects yet.
      </p>
    );
  }
  return projects.map((project) => {
    const active = Object.entries(project.counts)
      .filter(([status]) => status !== "live")
      .reduce((sum, [, value]) => sum + value, 0);
    return (
      <NavLink
        key={project.key}
        href={`/projects/${project.key}`}
        match="prefix"
        icon={
          <span className="flex size-5 items-center justify-center rounded bg-muted font-mono text-[0.6rem] font-semibold">
            {project.key.slice(0, 2)}
          </span>
        }
        badge={active > 0 ? active : null}
      >
        {project.name}
      </NavLink>
    );
  });
}

export function AppSidebar() {
  return (
    <Sidebar collapsible="offcanvas">
      {/* shadcn's sidebar is plain divs; this makes it a landmark. */}
      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
        <SidebarHeader>
          <Link
            href="/"
            className="flex items-center gap-2 px-2 py-1.5 font-semibold"
          >
            <BrandMark />
            <span className="tracking-tight">Task Tracker</span>
          </Link>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <Suspense
                  fallback={
                    <NavLink href="/inbox" icon={<InboxIcon />}>
                      Inbox
                    </NavLink>
                  }
                >
                  <InboxLink />
                </Suspense>
                <Suspense
                  fallback={
                    <NavLink href="/in-progress" icon={<ActivityIcon />}>
                      In progress
                    </NavLink>
                  }
                >
                  <InProgressLink />
                </Suspense>
                <Suspense
                  fallback={
                    <NavLink href="/manual" icon={<HandIcon />}>
                      Manual
                    </NavLink>
                  }
                >
                  <ManualLink />
                </Suspense>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>Projects</SidebarGroupLabel>
            <CreateProjectDialog
              trigger={
                <SidebarGroupAction title="New project">
                  <PlusIcon /> <span className="sr-only">New project</span>
                </SidebarGroupAction>
              }
            />
            <SidebarGroupContent>
              <SidebarMenu>
                <Suspense
                  fallback={["w-3/4", "w-2/3", "w-1/2"].map((width) => (
                    <li
                      key={width}
                      aria-hidden
                      className="flex h-8 items-center gap-2 px-2"
                    >
                      <Skeleton className="size-5 rounded" />
                      <Skeleton className={`h-4 ${width}`} />
                    </li>
                  ))}
                >
                  <ProjectLinks />
                </Suspense>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>On hold</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <NavLink href="/parked" icon={<PauseCircleIcon />}>
                  Parked
                </NavLink>
                <NavLink href="/canceled" icon={<XCircleIcon />}>
                  Canceled
                </NavLink>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <div className="flex items-center justify-between">
            <SidebarMenu className="flex-1">
              <NavLink href="/settings" icon={<SettingsIcon />} match="prefix">
                Settings
              </NavLink>
            </SidebarMenu>
            <ThemeToggle />
          </div>
        </SidebarFooter>
        <SidebarRail />
      </nav>
    </Sidebar>
  );
}
