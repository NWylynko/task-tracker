"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { createProjectAction } from "@/app/(app)/actions";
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
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/lib/use-action";

export function CreateProjectDialog({ trigger }: { trigger: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [repos, setRepos] = useState("");
  const [description, setDescription] = useState("");
  const { pending, run } = useAction();
  const router = useRouter();

  const suggestedKey = name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word, _index, words) =>
      words.length > 1 ? word[0] : word.slice(0, 4),
    )
    .join("")
    .slice(0, 10);

  async function submit() {
    const value = await run(
      () =>
        createProjectAction({
          name,
          key: keyTouched ? key : suggestedKey,
          description,
          repos: repos
            .split(/[\s,]+/)
            .map((repo) => repo.trim())
            .filter(Boolean),
        }),
      { success: (project) => `Created ${project.key}` },
    );
    if (value) {
      setOpen(false);
      setName("");
      setKey("");
      setKeyTouched(false);
      setRepos("");
      setDescription("");
      router.push(`/projects/${value.key}`);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>
              Items in it get keys like{" "}
              {(keyTouched ? key : suggestedKey) || "APP"}-1.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="py-4">
            <Field>
              <FieldLabel htmlFor="project-name">Name</FieldLabel>
              <Input
                id="project-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
                required
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="project-key">Key</FieldLabel>
              <Input
                id="project-key"
                value={keyTouched ? key : suggestedKey}
                onChange={(event) => {
                  setKeyTouched(true);
                  setKey(event.target.value.toUpperCase());
                }}
                maxLength={10}
                pattern="[A-Za-z][A-Za-z0-9]{1,9}"
                required
                className="font-mono uppercase"
              />
              <FieldDescription>
                2-10 letters or digits, starting with a letter.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="project-repos">Repositories</FieldLabel>
              <Input
                id="project-repos"
                value={repos}
                onChange={(event) => {
                  setRepos(event.target.value);
                }}
                placeholder="acme/web, acme/api"
                className="font-mono"
              />
              <FieldDescription>
                Where agents work on this project (owner/name).
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="project-description">Description</FieldLabel>
              <Textarea
                id="project-description"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                }}
                rows={3}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={pending || name.trim() === ""}>
              Create project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
