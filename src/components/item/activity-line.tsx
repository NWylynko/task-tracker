import Link from "next/link";
import type { ReactNode } from "react";
import { formatDay, STATUS_META } from "@/lib/display";
import { ITEM_STATUSES, type ItemStatus } from "@/lib/enums";

const RELATION_PHRASES: Record<string, Record<string, string>> = {
  blocks: { outgoing: "blocks", incoming: "is blocked by" },
  related: { outgoing: "is related to", incoming: "is related to" },
  duplicate: { outgoing: "is a duplicate of", incoming: "is duplicated by" },
};

function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

function stage(value: unknown): string {
  return ITEM_STATUSES.includes(value as ItemStatus)
    ? STATUS_META[value as ItemStatus].label
    : str(value);
}

function KeyLink({ value }: { value: unknown }) {
  const key = str(value);
  return (
    <Link
      href={`/${key}`}
      className="font-mono text-xs text-foreground hover:underline"
    >
      {key}
    </Link>
  );
}

/** A link's URL from history data; only https URLs become links. */
function ExternalUrl({ value, title }: { value: unknown; title?: unknown }) {
  const url = str(value);
  const label = str(title) || url;
  if (!url.startsWith("https://")) return <span>{label}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-foreground hover:underline"
    >
      {label}
    </a>
  );
}

function Note({ value }: { value: unknown }) {
  const text = str(value);
  return text ? <span className="text-foreground/80">: {text}</span> : null;
}

type Change = { from: unknown; to: unknown };

function describeChanges(changes: Record<string, Change>): ReactNode[] {
  const parts: ReactNode[] = [];
  for (const [field, change] of Object.entries(changes)) {
    switch (field) {
      case "title":
        parts.push(
          <span key={field}>renamed it from “{str(change.from)}”</span>,
        );
        break;
      case "description":
        parts.push(<span key={field}>edited the description</span>);
        break;
      case "parent":
        parts.push(
          change.to ? (
            <span key={field}>
              set the parent to <KeyLink value={change.to} />
            </span>
          ) : (
            <span key={field}>
              removed the parent <KeyLink value={change.from} />
            </span>
          ),
        );
        break;
      case "owner":
        parts.push(
          <span key={field}>
            {change.to
              ? "marked it as the owner's to do by hand"
              : "handed it back to the agents"}
          </span>,
        );
        break;
      case "waitingFor":
        parts.push(
          <span key={field}>
            {change.to
              ? `noted that it waits for ${str(change.to)}`
              : `noted that it no longer waits for ${str(change.from)}`}
          </span>,
        );
        break;
      case "readyOn":
        parts.push(
          <span key={field}>
            {change.to
              ? `put it off until ${formatDay(str(change.to))}`
              : `removed its date, ${formatDay(str(change.from))}`}
          </span>,
        );
        break;
      default:
        parts.push(
          <span key={field}>
            changed {field} from {str(change.from) || "none"} to{" "}
            {str(change.to) || "none"}
          </span>,
        );
    }
  }
  return parts;
}

function join(parts: ReactNode[]): ReactNode {
  return parts.flatMap((part, index) =>
    index === 0 ? [part] : [<span key={`sep-${String(index)}`}>, </span>, part],
  );
}

/** One activity entry as a sentence fragment following the actor's name. */
export function describeActivity(
  kind: string,
  data: Record<string, unknown>,
): ReactNode {
  switch (kind) {
    case "created":
      return (
        <>
          created it in {stage(data.status)}
          {data.owner ? ", for the owner to do by hand" : ""}
          {data.readyOn ? ` from ${formatDay(str(data.readyOn))}` : ""}
          {data.waitingFor ? `, waiting for ${str(data.waitingFor)}` : ""}
        </>
      );
    case "updated":
      return join(
        describeChanges((data.changes ?? {}) as Record<string, Change>),
      );
    case "labels_changed": {
      const added = (data.added ?? []) as string[];
      const removed = (data.removed ?? []) as string[];
      return join([
        ...(added.length
          ? [<span key="a">added {added.join(", ")}</span>]
          : []),
        ...(removed.length
          ? [<span key="r">removed {removed.join(", ")}</span>]
          : []),
      ]);
    }
    case "moved":
      return (
        <>
          moved it from {stage(data.from)} to{" "}
          <span className="font-medium text-foreground">{stage(data.to)}</span>
          {data.unclaimed ? ", unclaimed" : ""}
          <Note value={data.note} />
        </>
      );
    case "ranked":
      return (
        <>
          ranked it {data.before ? "above" : "below"}{" "}
          <KeyLink value={data.before ?? data.after} />
        </>
      );
    case "held":
      return (
        <>
          {data.kind === "parked" ? "parked it" : "canceled it"}
          {data.duplicateOf ? (
            <>
              {" "}
              as a duplicate of <KeyLink value={data.duplicateOf} />
            </>
          ) : null}
          <Note value={data.reason} />
        </>
      );
    case "hold_lifted":
      return (
        <>
          {data.kind === "parked" ? "unparked it" : "lifted the cancel"}, back
          in {stage(data.status)}
          <Note value={data.note} />
        </>
      );
    case "claimed":
      return <>claimed it{data.reason ? ` (${str(data.reason)})` : ""}</>;
    case "released":
      return (
        <>
          released {str(data.agent)}&apos;s claim
          {data.reason
            ? ` (${str(data.reason)})`
            : data.forced
              ? " (forced)"
              : ""}
          <Note value={data.note} />
        </>
      );
    case "agent_started":
      return (
        <>
          started the agent{" "}
          <span className="font-medium text-foreground">{str(data.agent)}</span>
        </>
      );
    case "question_asked":
      return <>asked Q{str(data.number)}</>;
    case "question_answered":
      return (
        <>
          {data.relayed
            ? "relayed the owner's answer to"
            : data.edited
              ? "edited the answer to"
              : "answered"}{" "}
          Q{str(data.number)}
        </>
      );
    case "question_withdrawn":
      return (
        <>
          withdrew Q{str(data.number)}
          <Note value={data.reason} />
        </>
      );
    case "link_added":
      return (
        <>
          {data.retitled ? "retitled the link" : "linked"}{" "}
          <ExternalUrl value={data.url} title={data.title} />
        </>
      );
    case "link_removed":
      return (
        <>
          removed the link <ExternalUrl value={data.url} />
        </>
      );
    case "relation_added":
    case "relation_removed":
      return (
        <>
          {kind === "relation_added" ? "noted this" : "removed the link: this"}{" "}
          {RELATION_PHRASES[str(data.kind)]?.[str(data.direction)] ??
            str(data.kind)}{" "}
          <KeyLink value={data.other} />
        </>
      );
    case "work_recorded":
      return (
        <>
          recorded{" "}
          <span className="font-mono text-xs text-foreground">
            {str(data.ref)}
          </span>
          {data.stackedOn ? (
            <>
              {" "}
              stacked on{" "}
              <span className="font-mono text-xs text-foreground">
                {str(data.stackedOn)}
              </span>
            </>
          ) : null}
        </>
      );
    case "work_removed":
      return (
        <>
          took{" "}
          <span className="font-mono text-xs text-foreground">
            {str(data.ref)}
          </span>{" "}
          off this ticket
        </>
      );
    case "work_updated": {
      const changes = (data.changes ?? {}) as Record<string, Change>;
      const parts = Object.entries(changes).map(([field, change]) => {
        if (field === "pr")
          return <span key={field}>opened PR #{str(change.to)}</span>;
        if (field === "state")
          return <span key={field}>marked it {str(change.to)}</span>;
        return (
          <span key={field}>restacked it on {str(change.to) || "nothing"}</span>
        );
      });
      return (
        <>
          updated{" "}
          <span className="font-mono text-xs text-foreground">
            {str(data.ref)}
          </span>
          : {join(parts)}
        </>
      );
    }
    case "attachment_added":
      return (
        <>
          attached{" "}
          <a
            href={`/attachments/${str(data.id)}`}
            className="text-foreground hover:underline"
            target="_blank"
            rel="noreferrer"
          >
            {str(data.filename)}
          </a>
          {data.commentId ? " to a comment" : ""}
        </>
      );
    case "attachment_removed":
      return <>removed the attachment {str(data.filename)}</>;
    default:
      return kind.replaceAll("_", " ");
  }
}
