import { BotIcon, CircleUserIcon } from "lucide-react";
import Link from "next/link";
import { RelativeTime } from "@/components/item-meta";
import { Markdown } from "@/components/markdown";
import { describeActivity } from "@/components/item/activity-line";
import { CommentCard } from "@/components/item/comment-box";
import { ProgressRun } from "@/components/item/progress-run";
import type { ActorKind } from "@/lib/enums";
import { db } from "@/server/db/client";
import {
  getTimeline,
  type CommentView,
  type TimelineEntry,
} from "@/server/domain/queries";

type Block =
  | { type: "entry"; entry: TimelineEntry }
  | { type: "progress"; comments: CommentView[] };

function ActorIcon({ kind }: { kind: ActorKind }) {
  return kind === "agent" ? (
    <BotIcon
      className="size-4 shrink-0 text-muted-foreground"
      aria-label="Agent"
    />
  ) : (
    <CircleUserIcon
      className="size-4 shrink-0 text-muted-foreground"
      aria-label="Owner"
    />
  );
}

function CommentEntry({ comment }: { comment: CommentView }) {
  return (
    <CommentCard
      id={comment.id}
      source={comment.body}
      editable={comment.authorKind === "owner"}
      header={
        <>
          <ActorIcon kind={comment.authorKind} />
          <span className="font-medium wrap-anywhere text-foreground">
            {comment.author}
          </span>
          <RelativeTime date={comment.createdAt} />
          {comment.editedAt ? <span>· edited</span> : null}
          <span className="ml-auto font-mono wrap-anywhere">
            {comment.workRef}
          </span>
        </>
      }
      body={<Markdown source={comment.body} />}
    />
  );
}

function ProgressLine({ comment }: { comment: CommentView }) {
  return (
    <li className="text-sm">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium wrap-anywhere text-foreground">
          {comment.author}
        </span>
        {comment.workRef ? (
          <span className="font-mono wrap-anywhere">{comment.workRef}</span>
        ) : null}
        <RelativeTime date={comment.createdAt} />
      </div>
      <Markdown source={comment.body} className="text-muted-foreground" />
    </li>
  );
}

export async function Timeline({
  itemKey,
  all,
}: {
  itemKey: string;
  all: boolean;
}) {
  const { entries, nextBefore } = await getTimeline(db(), itemKey, {
    limit: all ? 200 : 60,
  });
  const blocks: Block[] = [];
  for (const entry of entries.toReversed()) {
    const last = blocks.at(-1);
    if (entry.type === "comment" && entry.comment.kind === "progress") {
      if (last?.type === "progress") last.comments.push(entry.comment);
      else blocks.push({ type: "progress", comments: [entry.comment] });
    } else {
      blocks.push({ type: "entry", entry });
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {nextBefore ? (
        <Link
          href="?history=all"
          scroll={false}
          className="text-xs text-muted-foreground hover:underline"
        >
          Show older history
        </Link>
      ) : null}
      <ol className="flex flex-col gap-3" aria-label="History">
        {blocks.map((block) => {
          if (block.type === "progress") {
            const first = block.comments[0];
            const latest = block.comments.at(-1);
            if (!first || !latest) return null;
            const authors = [
              ...new Set(block.comments.map((comment) => comment.author)),
            ].join(", ");
            return (
              <li key={`progress-${first.id}`}>
                <ProgressRun
                  summary={
                    <>
                      {block.comments.length} progress update
                      {block.comments.length === 1 ? "" : "s"} from {authors} ·{" "}
                      <RelativeTime date={latest.createdAt} />
                    </>
                  }
                >
                  {block.comments.map((comment) => (
                    <ProgressLine key={comment.id} comment={comment} />
                  ))}
                </ProgressRun>
              </li>
            );
          }
          const { entry } = block;
          if (entry.type === "comment") {
            return (
              <CommentEntry key={entry.comment.id} comment={entry.comment} />
            );
          }
          return (
            <li
              key={entry.id}
              className="flex items-start gap-2 px-1 text-xs text-muted-foreground"
            >
              <ActorIcon kind={entry.actorKind} />
              <p className="min-w-0 flex-1 leading-5 wrap-anywhere">
                <span className="font-medium text-foreground">
                  {entry.actor}
                </span>{" "}
                {entry.via ? <>via {entry.via} </> : null}
                {describeActivity(entry.kind, entry.data)} ·{" "}
                <RelativeTime date={entry.at} />
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
