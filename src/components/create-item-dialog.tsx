"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { createItemAction } from "@/app/(app)/actions";
import { PriorityIcon, TypeIcon } from "@/components/item-meta";
import { PRIORITY_META, TYPE_META } from "@/lib/display";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  ITEM_PRIORITIES,
  ITEM_TYPES,
  type ItemPriority,
  type ItemType,
} from "@/lib/enums";
import { useAction } from "@/lib/use-action";

type Props = {
  projects: { key: string; name: string }[];
  defaultProject?: string | undefined;
  parent?: string | undefined;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

const START_STATUSES = [
  { value: "backlog", label: "Backlog (raw issue)" },
  { value: "triaged", label: "Triaged (ready ticket)" },
  { value: "todo", label: "Todo" },
] as const;

export function CreateItemDialog({
  projects,
  defaultProject,
  parent,
  trigger,
  open,
  onOpenChange,
}: Props) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [chosenProject, setProject] = useState<string | null>(null);
  const project = chosenProject ?? defaultProject ?? projects[0]?.key ?? "";
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<ItemType>("feature");
  const [priority, setPriority] = useState<ItemPriority>("none");
  const [status, setStatus] = useState<
    (typeof START_STATUSES)[number]["value"]
  >(parent ? "triaged" : "backlog");
  const { pending, run } = useAction();

  async function submit() {
    const created = await run(() =>
      createItemAction({
        project,
        title,
        description,
        type,
        priority,
        status,
        ...(parent ? { parent } : {}),
      }),
    );
    if (created) {
      toast.success(`Created ${created.key}`, {
        action: {
          label: "Open",
          onClick: () => {
            router.push(`/${created.key}`);
          },
        },
      });
      setTitle("");
      setDescription("");
      setProject(null);
      setOpen(false);
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={setOpen}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent className="sm:max-w-xl">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {parent ? `New sub-item of ${parent}` : "New item"}
            </DialogTitle>
            <DialogDescription>
              Capture a bug report, feature request or improvement idea. Triage
              it later, or let an agent do it.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            {projects.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Create a project first in{" "}
                <Link className="underline" href="/settings">
                  Settings
                </Link>
                .
              </p>
            ) : null}
            {projects.length > 1 && !parent ? (
              <Field>
                <FieldLabel htmlFor="item-project">Project</FieldLabel>
                <Select value={project} onValueChange={setProject}>
                  <SelectTrigger id="item-project" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {projects.map((entry) => (
                      <SelectItem key={entry.key} value={entry.key}>
                        <span className="font-mono text-xs text-muted-foreground">
                          {entry.key}
                        </span>{" "}
                        {entry.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor="item-title">Title</FieldLabel>
              <Input
                id="item-title"
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                }}
                placeholder="What's wrong or what's wanted?"
                required
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel>Type</FieldLabel>
              <ToggleGroup
                type="single"
                variant="outline"
                value={type}
                onValueChange={(value) => {
                  if (value) setType(value as ItemType);
                }}
                className="justify-start"
              >
                {ITEM_TYPES.map((value) => (
                  <ToggleGroupItem
                    key={value}
                    value={value}
                    aria-label={TYPE_META[value].label}
                    className="gap-1.5 px-3"
                  >
                    <TypeIcon type={value} />
                    {TYPE_META[value].label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor="item-priority">Priority</FieldLabel>
                <Select
                  value={priority}
                  onValueChange={(value) => {
                    setPriority(value as ItemPriority);
                  }}
                >
                  <SelectTrigger id="item-priority" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ITEM_PRIORITIES.map((value) => (
                      <SelectItem key={value} value={value}>
                        <PriorityIcon priority={value} />{" "}
                        {PRIORITY_META[value].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="item-start">Start in</FieldLabel>
                <Select
                  value={status}
                  onValueChange={(value) => {
                    setStatus(value as typeof status);
                  }}
                >
                  <SelectTrigger id="item-start" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {START_STATUSES.map((entry) => (
                      <SelectItem key={entry.value} value={entry.value}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="item-description">Description</FieldLabel>
              <Textarea
                id="item-description"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                }}
                rows={6}
                placeholder="Markdown. Steps to reproduce, context, links…"
                className="font-mono text-sm"
              />
            </Field>
          </FieldGroup>
          <DialogFooter className="items-center">
            <span className="mr-auto hidden text-xs text-muted-foreground sm:inline">
              <Kbd>⌘</Kbd> <Kbd>Enter</Kbd> to create
            </span>
            <Button
              type="submit"
              disabled={pending || title.trim() === "" || !project}
            >
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
