"use client";

import { CircleHelpIcon, PlusIcon, UndoIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  answerQuestionAction,
  askQuestionsAction,
  withdrawQuestionAction,
} from "@/app/(app)/actions";
import { RelativeTime } from "@/components/item-meta";
import { MarkdownEditor } from "@/components/markdown-editor";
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
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/lib/use-action";

/** An open question with its answer box. `body` is server-rendered markdown. */
export function OpenQuestion({
  itemKey,
  number,
  askedBy,
  askedAt,
  options,
  recommended,
  body,
}: {
  itemKey: string;
  number: number;
  askedBy: string;
  askedAt: Date;
  /** Ready-made answers, each a button (TT-27). */
  options: string[];
  /** The option the asker recommends, counted from 1. */
  recommended: number | null;
  body: ReactNode;
}) {
  const [answer, setAnswer] = useState("");
  const { pending, run } = useAction();

  async function submit(text = answer) {
    if (text.trim() === "") return;
    const result = await run(
      () =>
        answerQuestionAction({ key: itemKey, question: number, answer: text }),
      {
        success: `Answered Q${number}`,
      },
    );
    if (result) setAnswer("");
  }

  return (
    <li
      className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3"
      data-testid={`question-${number}`}
    >
      <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
        <CircleHelpIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
        <span className="font-medium text-foreground">Q{number}</span>
        <span className="wrap-anywhere">
          from {askedBy} · <RelativeTime date={askedAt} />
        </span>
        <WithdrawQuestion itemKey={itemKey} number={number} />
      </div>
      {body}
      {options.length > 0 ? (
        <div
          role="group"
          aria-label={`Options for Q${number}`}
          className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap"
        >
          {options.map((option, index) => {
            const pick = recommended === index + 1;
            return (
              <Button
                key={option}
                variant={pick ? "default" : "outline"}
                size="sm"
                className="h-auto min-h-9 max-w-full flex-col items-start gap-0 py-1.5 text-left whitespace-normal"
                disabled={pending}
                onClick={() => void submit(option)}
              >
                {pick ? (
                  <span className="text-xs font-normal">
                    Go with recommendation
                  </span>
                ) : null}
                <span className="max-w-full break-words">{option}</span>
              </Button>
            );
          })}
        </div>
      ) : null}
      <div className="mt-3 flex flex-col gap-2">
        <MarkdownEditor
          label={`Answer to Q${number}`}
          value={answer}
          onChange={setAnswer}
          onSubmit={() => void submit()}
          rows={3}
          placeholder={
            options.length > 0 ? "Or type your own answer…" : "Your answer…"
          }
        />
        <div className="flex justify-end">
          <Button
            size="sm"
            onClick={() => void submit()}
            disabled={pending || answer.trim() === ""}
          >
            Answer
          </Button>
        </div>
      </div>
    </li>
  );
}

function WithdrawQuestion({
  itemKey,
  number,
}: {
  itemKey: string;
  number: number;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { pending, run } = useAction();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 gap-1 px-2 text-xs"
        >
          <UndoIcon className="size-3" /> Withdraw
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () =>
                withdrawQuestionAction({
                  key: itemKey,
                  question: number,
                  reason,
                }),
              {
                success: `Withdrew Q${number}`,
              },
            ).then((result) => {
              if (result) setOpen(false);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Withdraw Q{number}?</DialogTitle>
            <DialogDescription>
              The question stays in the history, marked as withdrawn, and no
              longer blocks the move to Todo.
            </DialogDescription>
          </DialogHeader>
          <Input
            className="my-4"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
            }}
            placeholder="Why it no longer needs an answer"
            aria-label="Reason"
            required
            autoFocus
          />
          <DialogFooter>
            <Button type="submit" disabled={pending || reason.trim() === ""}>
              Withdraw
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Edit a previous answer. */
export function EditAnswer({
  itemKey,
  number,
  answer,
}: {
  itemKey: string;
  number: number;
  answer: string;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(answer);
  const { pending, run } = useAction();
  if (!editing) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-6 px-2 text-xs"
        onClick={() => {
          setValue(answer);
          setEditing(true);
        }}
      >
        Edit answer
      </Button>
    );
  }
  return (
    <div className="mt-2 flex w-full flex-col gap-2">
      <MarkdownEditor
        label={`Answer to Q${number}`}
        value={value}
        onChange={setValue}
        rows={3}
        autoFocus
      />
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setEditing(false);
          }}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={pending || value.trim() === ""}
          onClick={() =>
            void run(
              () =>
                answerQuestionAction({
                  key: itemKey,
                  question: number,
                  answer: value,
                }),
              {
                success: `Updated the answer to Q${number}`,
              },
            ).then((result) => {
              if (result) setEditing(false);
            })
          }
        >
          Save
        </Button>
      </div>
    </div>
  );
}

export function AskQuestions({ itemKey }: { itemKey: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const { pending, run } = useAction();
  const questions = text
    .split(/\n\s*\n/)
    .map((question) => question.trim())
    .filter(Boolean);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs text-muted-foreground"
        >
          <PlusIcon className="size-3.5" /> Add question
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => askQuestionsAction({ key: itemKey, questions }), {
              success:
                questions.length === 1
                  ? "Question added"
                  : `${questions.length} questions added`,
            }).then((result) => {
              if (result) {
                setText("");
                setOpen(false);
              }
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Add open questions</DialogTitle>
            <DialogDescription>
              Questions that need an answer before work starts. Separate
              questions with a blank line. While any is open, the ticket
              can&apos;t move to Todo.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            className="my-4 font-mono text-sm"
            rows={6}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
            aria-label="Questions"
            autoFocus
          />
          <DialogFooter>
            <Button type="submit" disabled={pending || questions.length === 0}>
              Add{" "}
              {questions.length > 1
                ? `${questions.length} questions`
                : "question"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
