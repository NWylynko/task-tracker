"use client";

import {
  ArchiveIcon,
  FolderIcon,
  MoonIcon,
  PauseCircleIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  XCircleIcon,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { quickSearchAction } from "@/app/(app)/actions";
import { CreateItemDialog } from "@/components/create-item-dialog";
import { StatusIcon } from "@/components/item-meta";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import type { ItemStatus, ProjectOrdering } from "@/lib/enums";
import { rememberTrail } from "@/lib/item-trail";
import type { AttachmentSettings } from "@/lib/uploads";

type Result = {
  key: string;
  title: string;
  status: ItemStatus;
  held: string | null;
};
type Project = { key: string; name: string; ordering: ProjectOrdering };

export function CommandPalette({
  projects,
  attachmentSettings,
  ownerName,
}: {
  projects: Project[];
  attachmentSettings: AttachmentSettings;
  ownerName: string;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; items: Result[] }>({
    query: "",
    items: [],
  });
  const latest = useRef(0);
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const pathname = usePathname();
  const currentProject =
    /^\/projects\/([A-Z][A-Z0-9]{1,9})/.exec(pathname)?.[1] ??
    /^\/([A-Z][A-Z0-9]{1,9})-\d+$/.exec(pathname)?.[1];

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const trimmedQuery = query.trim();
  const results = trimmedQuery === "" ? [] : found.items;
  const searching = trimmedQuery !== "" && found.query !== trimmedQuery;

  useEffect(() => {
    if (trimmedQuery === "") return;
    const id = ++latest.current;
    const timer = setTimeout(() => {
      void quickSearchAction(trimmedQuery).then((result) => {
        if (id !== latest.current) return;
        setFound({ query: trimmedQuery, items: result.ok ? result.value : [] });
      });
    }, 150);
    return () => {
      clearTimeout(timer);
    };
  }, [trimmedQuery]);

  function go(href: string) {
    setOpen(false);
    setQuery("");
    router.push(href);
  }

  const needle = query.trim().toLowerCase();
  const matches = (text: string) =>
    needle === "" || text.toLowerCase().includes(needle);
  const projectCommands = projects.filter((project) =>
    matches(`${project.key} ${project.name}`),
  );
  const destinations = [
    {
      value: "parked",
      label: "Parked",
      icon: PauseCircleIcon,
      terms: "parked held",
      run: () => {
        go("/parked");
      },
    },
    {
      value: "canceled",
      label: "Canceled",
      icon: XCircleIcon,
      terms: "canceled cancelled held",
      run: () => {
        go("/canceled");
      },
    },
    {
      value: "projects",
      label: "All projects",
      icon: ArchiveIcon,
      terms: "all projects home",
      run: () => {
        go("/");
      },
    },
    {
      value: "settings",
      label: "Settings",
      icon: SettingsIcon,
      terms: "settings labels agents connections",
      run: () => {
        go("/settings");
      },
    },
    {
      value: "theme",
      label: "Toggle theme",
      icon: resolvedTheme === "dark" ? SunIcon : MoonIcon,
      terms: "theme dark light toggle",
      run: () => {
        setTheme(resolvedTheme === "dark" ? "light" : "dark");
        setOpen(false);
      },
    },
  ].filter((destination) => matches(destination.terms));

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-8 w-full max-w-64 justify-start gap-2 text-muted-foreground"
        onClick={() => {
          setOpen(true);
        }}
      >
        <SearchIcon className="size-4" />
        <span className="flex-1 text-left">Search…</span>
        <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Search"
        description="Search tickets and commands"
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search tickets, or type a command…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty>
              {searching ? "Searching…" : "No results."}
            </CommandEmpty>
            {results.length > 0 ? (
              <CommandGroup heading="Tickets">
                {results.map((result) => (
                  <CommandItem
                    key={result.key}
                    value={`item-${result.key}`}
                    onSelect={() => {
                      rememberTrail(results.map(({ key }) => key));
                      go(`/${result.key}`);
                    }}
                  >
                    <StatusIcon status={result.status} />
                    <span className="w-20 shrink-0 font-mono text-xs text-muted-foreground">
                      {result.key}
                    </span>
                    <span className="truncate">{result.title}</span>
                    {result.held ? (
                      <CommandShortcut>{result.held}</CommandShortcut>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {matches("new item create issue ticket") && projects.length > 0 ? (
              <CommandGroup heading="Actions">
                <CommandItem
                  value="new-item"
                  onSelect={() => {
                    setOpen(false);
                    setCreating(true);
                  }}
                >
                  <PlusIcon /> New item
                  <CommandShortcut>C</CommandShortcut>
                </CommandItem>
              </CommandGroup>
            ) : null}
            {projectCommands.length > 0 ? (
              <CommandGroup heading="Projects">
                {projectCommands.map((project) => (
                  <CommandItem
                    key={project.key}
                    value={`project-${project.key}`}
                    onSelect={() => {
                      go(`/projects/${project.key}`);
                    }}
                  >
                    <FolderIcon />
                    <span className="w-14 font-mono text-xs text-muted-foreground">
                      {project.key}
                    </span>
                    {project.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {destinations.length > 0 ? (
              <CommandGroup heading="Go to">
                {destinations.map((destination) => (
                  <CommandItem
                    key={destination.value}
                    value={destination.value}
                    onSelect={destination.run}
                  >
                    <destination.icon /> {destination.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </CommandDialog>
      <CreateItemDialog
        projects={projects}
        attachmentSettings={attachmentSettings}
        ownerName={ownerName}
        defaultProject={currentProject}
        open={creating}
        onOpenChange={setCreating}
      />
      <NewItemShortcut
        onTrigger={() => {
          setCreating(true);
        }}
      />
    </>
  );
}

/** "c" anywhere outside a text field opens the new-item dialog. */
function NewItemShortcut({ onTrigger }: { onTrigger: () => void }) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.isContentEditable === true ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "") ||
        document.querySelector("[role=dialog]") !== null;
      if (
        !typing &&
        event.key === "c" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        onTrigger();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onTrigger]);
  return null;
}
