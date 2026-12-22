"use client";

import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { useState } from "react";
import { updateProjectAction } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PROJECT_ORDERINGS, type ProjectOrdering } from "@/lib/enums";
import { useAction } from "@/lib/use-action";

const ORDERING_LABELS: Record<ProjectOrdering, string> = {
  priority: "By priority",
  rank: "By ranking",
};

type Project = {
  key: string;
  name: string;
  description: string;
  repos: string[];
  ordering: ProjectOrdering;
  website: string | null;
  archived: boolean;
};

export function ProjectSettings({ project }: { project: Project }) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [repos, setRepos] = useState(project.repos.join(", "));
  const [ordering, setOrdering] = useState(project.ordering);
  const [website, setWebsite] = useState(project.website ?? "");
  const { pending, run } = useAction();
  const parsedRepos = repos
    .split(/[\s,]+/)
    .map((repo) => repo.trim())
    .filter(Boolean);
  const dirty =
    name !== project.name ||
    description !== project.description ||
    ordering !== project.ordering ||
    parsedRepos.join(",") !== project.repos.join(",") ||
    website.trim() !== (project.website ?? "");

  return (
    <form
      className="rounded-lg border p-4"
      aria-label={`${project.key} settings`}
      onSubmit={(event) => {
        event.preventDefault();
        void run(
          () =>
            updateProjectAction({
              key: project.key,
              name,
              description,
              repos: parsedRepos,
              ...(ordering !== project.ordering ? { ordering } : {}),
              website: website.trim() || null,
            }),
          {
            success: `Saved ${project.key}`,
          },
        );
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <span className="font-mono text-sm font-semibold">{project.key}</span>
        {project.archived ? (
          <span className="text-xs text-muted-foreground">archived</span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto gap-1.5 text-muted-foreground"
          disabled={pending}
          onClick={() =>
            void run(
              () =>
                updateProjectAction({
                  key: project.key,
                  archived: !project.archived,
                }),
              {
                success: project.archived
                  ? `Restored ${project.key}`
                  : `Archived ${project.key}`,
              },
            )
          }
        >
          {project.archived ? (
            <ArchiveRestoreIcon className="size-4" />
          ) : (
            <ArchiveIcon className="size-4" />
          )}
          {project.archived ? "Restore" : "Archive"}
        </Button>
      </div>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${project.key}-name`}>Name</FieldLabel>
          <Input
            id={`${project.key}-name`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${project.key}-repos`}>Repositories</FieldLabel>
          <Input
            id={`${project.key}-repos`}
            value={repos}
            onChange={(event) => {
              setRepos(event.target.value);
            }}
            className="font-mono"
            placeholder="acme/web, acme/api"
          />
          <FieldDescription>
            Agents use the first one as the default repo for work records.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${project.key}-ordering`}>
            Ticket order
          </FieldLabel>
          <Select
            value={ordering}
            onValueChange={(value) => {
              setOrdering(value as ProjectOrdering);
            }}
          >
            <SelectTrigger
              id={`${project.key}-ordering`}
              className="w-full sm:w-64"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROJECT_ORDERINGS.map((value) => (
                <SelectItem key={value} value={value}>
                  {ORDERING_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            {ordering === "rank"
              ? "One strict order, which you set by dragging tickets. Priorities are hidden but kept."
              : "Urgent tickets first, then high, medium and low."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${project.key}-website`}>Website</FieldLabel>
          <Input
            id={`${project.key}-website`}
            type="url"
            value={website}
            onChange={(event) => {
              setWebsite(event.target.value);
            }}
            placeholder="https://example.com"
          />
          <FieldDescription>
            Linked from the project&apos;s card and header. Leave empty for
            none.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${project.key}-description`}>
            Description
          </FieldLabel>
          <Textarea
            id={`${project.key}-description`}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
            rows={3}
          />
        </Field>
      </FieldGroup>
      <div className="mt-4 flex justify-end">
        <Button type="submit" size="sm" disabled={pending || !dirty}>
          Save
        </Button>
      </div>
    </form>
  );
}
