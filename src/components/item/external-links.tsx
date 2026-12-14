"use client";

import {
  CircleDotIcon,
  GitPullRequestIcon,
  LinkIcon,
  PlusIcon,
  SquareKanbanIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { addLinkAction, removeLinkAction } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAction } from "@/lib/use-action";

type ExternalLink = { url: string; title: string | null };

/** What a link points at, from its URL alone (nothing is fetched). */
export function linkKind(
  url: string,
): "linear" | "github-pr" | "github" | "other" {
  let host = "";
  let path = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname;
  } catch {
    return "other";
  }
  if (host === "linear.app" || host.endsWith(".linear.app")) return "linear";
  if (host === "github.com" || host.endsWith(".github.com")) {
    return /\/pull\/\d+/.test(path) ? "github-pr" : "github";
  }
  return "other";
}

const KIND_LABELS = {
  linear: "Linear",
  "github-pr": "GitHub pull request",
  github: "GitHub",
  other: "Link",
} as const;

function KindIcon({ url }: { url: string }) {
  const kind = linkKind(url);
  const Icon =
    kind === "linear"
      ? SquareKanbanIcon
      : kind === "github-pr"
        ? GitPullRequestIcon
        : kind === "github"
          ? CircleDotIcon
          : LinkIcon;
  return (
    <Icon
      className="size-3.5 shrink-0 text-muted-foreground"
      role="img"
      aria-label={KIND_LABELS[kind]}
    />
  );
}

export function ExternalLinks({
  itemKey,
  links,
}: {
  itemKey: string;
  links: ExternalLink[];
}) {
  const { pending, run } = useAction();
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");

  async function add() {
    const result = await run(
      () =>
        addLinkAction({
          key: itemKey,
          url,
          ...(title.trim() ? { title } : {}),
        }),
      { success: "Link added" },
    );
    if (result) {
      setUrl("");
      setTitle("");
      setAdding(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      {links.length === 0 && !adding ? (
        <p className="text-sm text-muted-foreground">No external links.</p>
      ) : null}
      <ul className="flex flex-col" aria-label="External links">
        {links.map((link) => (
          <li
            key={link.url}
            className="group flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted/50"
          >
            <KindIcon url={link.url} />
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 flex-1 truncate hover:underline"
              title={link.url}
            >
              {link.title ?? link.url}
            </a>
            <Button
              variant="ghost"
              size="icon"
              className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
              aria-label={`Remove link ${link.title ?? link.url}`}
              disabled={pending}
              onClick={() => {
                void run(() =>
                  removeLinkAction({ key: itemKey, url: link.url }),
                );
              }}
            >
              <XIcon className="size-3" />
            </Button>
          </li>
        ))}
      </ul>
      {adding ? (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          aria-label="Add a link"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <Input
            type="url"
            required
            placeholder="https://linear.app/…"
            aria-label="Link URL"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
            }}
            className="h-8 text-sm sm:flex-1"
            autoFocus
          />
          <Input
            placeholder="Title (optional)"
            aria-label="Link title"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
            className="h-8 text-sm sm:w-48"
          />
          <div className="flex gap-1">
            <Button type="submit" size="sm" className="h-8" disabled={pending}>
              Add
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8"
              onClick={() => {
                setAdding(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs text-muted-foreground"
            onClick={() => {
              setAdding(true);
            }}
          >
            <PlusIcon className="size-3.5" /> Add link
          </Button>
        </div>
      )}
    </div>
  );
}
