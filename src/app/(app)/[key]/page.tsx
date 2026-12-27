import {
  ActivityIcon,
  CircleHelpIcon,
  OctagonAlertIcon,
  PauseCircleIcon,
  PlusIcon,
  XCircleIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { ItemRow } from "@/components/board/item-row";
import { CreateItemDialog } from "@/components/create-item-dialog";
import { ItemList } from "@/components/item-list";
import { OwnerBadge, RelativeTime, StatusIcon } from "@/components/item-meta";
import { Markdown } from "@/components/markdown";
import { AttachmentList } from "@/components/attachments/attachment-list";
import { AttachmentProvider } from "@/components/attachments/use-attachment-uploads";
import { AgentStart } from "@/components/item/agent-start";
import { ClaimCard } from "@/components/item/claim-card";
import { CommentBox } from "@/components/item/comment-box";
import { DescriptionEditor } from "@/components/item/description-editor";
import { HoldMenu, LiftHoldButton } from "@/components/item/hold-controls";
import { ItemStepper } from "@/components/item/item-stepper";
import { Properties } from "@/components/item/properties";
import {
  AskQuestions,
  EditAnswer,
  OpenQuestion,
} from "@/components/item/questions";
import { ExternalLinks } from "@/components/item/external-links";
import { Relations } from "@/components/item/relations";
import { Timeline } from "@/components/item/timeline";
import { TitleEditor } from "@/components/item/title-editor";
import { WorkRecords } from "@/components/item/work-records";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { agentStartView } from "@/server/agent-starts/view";
import { getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import {
  attachmentSettings,
  listAttachments,
} from "@/server/domain/attachments";
import { DomainError } from "@/server/domain/errors";
import { isItemKey } from "@/server/domain/keys";
import {
  getItemDetail,
  itemNeighbours,
  listLabels,
} from "@/server/domain/queries";
import { readyToFinish } from "@/server/domain/umbrella";
import { cn } from "@/lib/utils";
import { env } from "@/server/env";

export async function generateMetadata({
  params,
}: PageProps<"/[key]">): Promise<Metadata> {
  const { key } = await params;
  return { title: key.toUpperCase() };
}

export default function ItemPage({
  params,
  searchParams,
}: PageProps<"/[key]">) {
  return (
    <Suspense fallback={<ItemSkeleton />}>
      <Item params={params} searchParams={searchParams} />
    </Suspense>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

async function Item({
  params,
  searchParams,
}: Pick<PageProps<"/[key]">, "params" | "searchParams">) {
  const viewer = await getViewer();
  const { key: rawKey } = await params;
  const { history } = await searchParams;
  if (!isItemKey(rawKey.toUpperCase())) notFound();
  const tx = db();
  let item;
  try {
    item = await getItemDetail(tx, rawKey, viewer);
  } catch (error) {
    if (error instanceof DomainError && error.code === "not_found") notFound();
    throw error;
  }
  const [allLabels, attachments, neighbours, agentStart] = await Promise.all([
    listLabels(tx),
    listAttachments(tx, item.key),
    itemNeighbours(tx, item.key),
    agentStartView(tx, item),
  ]);
  const uploadSettings = attachmentSettings();
  const open = item.questions.filter((question) => question.state === "open");
  const settled = item.questions.filter(
    (question) => question.state !== "open",
  );

  return (
    <AttachmentProvider itemKey={item.key} settings={uploadSettings}>
      <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6 px-3 py-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_19rem] lg:grid-rows-[auto_auto_1fr]">
        {/* Header */}
        <div className="flex flex-col gap-3 lg:col-start-1">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Link
              href={`/projects/${item.projectKey}`}
              className="hover:underline"
            >
              {item.projectKey}
            </Link>
            <span>/</span>
            <span className="font-mono text-xs">{item.key}</span>
            <StatusIcon status={item.status} className="ml-1" />
            <OwnerBadge owner={item.owner} />
            <div className="ml-auto flex items-center gap-1">
              <ItemStepper itemKey={item.key} fallback={neighbours} />
              {item.hold ? null : <HoldMenu itemKey={item.key} />}
            </div>
          </div>
          {item.hold ? (
            <Alert
              data-testid="hold-banner"
              className={cn(
                "wrap-anywhere",
                item.hold.kind === "canceled"
                  ? "border-destructive/40"
                  : "border-amber-500/40",
              )}
            >
              {item.hold.kind === "parked" ? (
                <PauseCircleIcon />
              ) : (
                <XCircleIcon />
              )}
              <AlertTitle>
                {item.hold.kind === "parked" ? "Parked" : "Canceled"}
                {item.hold.by ? ` by ${item.hold.by}` : ""}
                {item.hold.at ? (
                  <>
                    {" "}
                    ·{" "}
                    <RelativeTime date={item.hold.at} className="font-normal" />
                  </>
                ) : null}
              </AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-3">
                <span className="flex-1">{item.hold.reason}</span>
                <LiftHoldButton itemKey={item.key} kind={item.hold.kind} />
              </AlertDescription>
            </Alert>
          ) : null}
          <TitleEditor
            itemKey={item.key}
            title={item.title}
            revision={item.revision}
          />
        </div>

        {/* Questions and the latest progress: first on mobile */}
        <div className="flex flex-col gap-4 empty:hidden lg:col-start-1">
          {item.blockedBy.length > 0 ? (
            <Alert className="wrap-anywhere">
              <OctagonAlertIcon />
              <AlertTitle>Blocked</AlertTitle>
              <AlertDescription>
                <span>
                  Waiting on{" "}
                  {item.blockedBy.map((blocker, index) => (
                    <span key={blocker.key}>
                      {index > 0 ? ", " : ""}
                      <Link
                        href={`/${blocker.key}`}
                        className="font-mono underline-offset-2 hover:underline"
                      >
                        {blocker.key}
                      </Link>{" "}
                      ({blocker.title})
                    </span>
                  ))}
                </span>
              </AlertDescription>
            </Alert>
          ) : null}
          {open.length > 0 ? (
            <Section
              title={`Open questions (${String(open.length)})`}
              action={<AskQuestions itemKey={item.key} />}
            >
              <ol className="flex flex-col gap-3">
                {open.map((question) => (
                  <OpenQuestion
                    key={question.number}
                    itemKey={item.key}
                    number={question.number}
                    askedBy={question.askedBy}
                    askedAt={question.askedAt}
                    options={question.options}
                    recommended={question.recommended}
                    body={<Markdown source={question.body} />}
                  />
                ))}
              </ol>
            </Section>
          ) : null}
          {item.latestProgress ? (
            <div
              className="rounded-lg border bg-muted/30 p-3"
              data-testid="latest-progress"
            >
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <ActivityIcon className="size-3.5 text-emerald-500" />
                <span className="font-medium text-foreground">
                  Latest progress
                </span>
                <span className="wrap-anywhere">
                  {item.latestProgress.author} ·{" "}
                  <RelativeTime date={item.latestProgress.createdAt} />
                </span>
                {item.latestProgress.workRef ? (
                  <span className="ml-auto font-mono wrap-anywhere">
                    {item.latestProgress.workRef}
                  </span>
                ) : null}
              </div>
              <Markdown source={item.latestProgress.body} />
              {item.progressCount > 1 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {item.progressCount - 1} earlier update
                  {item.progressCount === 2 ? "" : "s"} in the history below.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Properties */}
        <aside className="flex flex-col gap-5 lg:col-start-2 lg:row-span-3 lg:row-start-1">
          <div className="rounded-lg border p-3">
            <Properties
              itemKey={item.key}
              status={item.status}
              moves={item.allowedMoves}
              type={item.type}
              priority={item.priority}
              ordering={item.ordering}
              rank={item.rank}
              labels={item.labels}
              allLabels={allLabels.map(({ name, color }) => ({ name, color }))}
              parent={item.parent}
              owner={item.owner !== null}
              waitingFor={item.waitingFor}
              readyOn={item.readyOn}
              ownerName={env().OWNER_NAME}
            />
          </div>
          <Section title="Claim">
            <ClaimCard
              itemKey={item.key}
              status={item.status}
              claim={item.claim}
              owner={item.owner}
            />
            {agentStart ? (
              <AgentStart
                itemKey={item.key}
                start={agentStart}
                mayCheck={viewer.kind === "owner"}
              />
            ) : null}
          </Section>
          <Section title="Branches and PRs">
            <WorkRecords itemKey={item.key} records={item.workRecords} />
          </Section>
          <div className="flex flex-col gap-0.5 text-xs wrap-anywhere text-muted-foreground">
            <p>
              Created by {item.createdBy} <RelativeTime date={item.createdAt} />
            </p>
            <p>
              Updated <RelativeTime date={item.updatedAt} />
            </p>
            <p className="font-mono break-all">{item.url}</p>
          </div>
        </aside>

        {/* Body */}
        <div className="flex min-w-0 flex-col gap-6 lg:col-start-1">
          <DescriptionEditor
            itemKey={item.key}
            source={item.description}
            revision={item.revision}
          >
            <Markdown source={item.description} />
          </DescriptionEditor>

          {open.length === 0 ? (
            <div className="-mt-3 flex justify-start">
              <AskQuestions itemKey={item.key} />
            </div>
          ) : null}

          <Section
            title={`Sub-items${item.children.length > 0 ? ` (${String(item.subItems.live)}/${String(item.children.length)} live)` : ""}`}
            action={
              <CreateItemDialog
                projects={[
                  {
                    key: item.projectKey,
                    name: item.projectKey,
                    ordering: item.ordering,
                  },
                ]}
                attachmentSettings={uploadSettings}
                ownerName={env().OWNER_NAME}
                defaultProject={item.projectKey}
                parent={item.key}
                trigger={
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 text-xs text-muted-foreground"
                  >
                    <PlusIcon className="size-3.5" /> Add sub-item
                  </Button>
                }
              />
            }
          >
            {item.children.length > 0 ? (
              <ItemList className="rounded-lg border">
                {item.children.map((child) => (
                  <ItemRow key={child.id} item={child} showStatus />
                ))}
              </ItemList>
            ) : null}
            {readyToFinish(item) ? (
              <p className="text-sm text-muted-foreground">
                Every sub-item is live or canceled, so this ticket may be ready
                to move to Live.
              </p>
            ) : null}
          </Section>

          <Section title="Related">
            <Relations itemKey={item.key} relations={item.relations} />
          </Section>

          <Section title="Links">
            <ExternalLinks
              itemKey={item.key}
              links={item.links.map(({ url, title }) => ({ url, title }))}
            />
          </Section>

          {attachments.length > 0 ? (
            <Section title={`Attachments (${String(attachments.length)})`}>
              <AttachmentList
                attachments={attachments.map((attachment) => ({
                  id: attachment.id,
                  url: attachment.url,
                  filename: attachment.filename,
                  kind: attachment.kind,
                  size: attachment.size,
                  uploadedBy: attachment.uploadedBy.name,
                  createdAt: attachment.createdAt,
                }))}
              />
            </Section>
          ) : null}

          {settled.length > 0 ? (
            <Collapsible>
              <CollapsibleTrigger className="flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground">
                <CircleHelpIcon className="size-4" />
                Answered and withdrawn questions ({settled.length})
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ol className="mt-2 flex flex-col gap-2">
                  {settled.map((question) => (
                    <li
                      key={question.number}
                      className="rounded-lg border p-3 text-sm"
                    >
                      <p className="mb-1 text-xs wrap-anywhere text-muted-foreground">
                        <span className="font-medium text-foreground">
                          Q{question.number}
                        </span>{" "}
                        from {question.askedBy}
                      </p>
                      <Markdown source={question.body} />
                      {question.state === "answered" &&
                      question.answer !== null ? (
                        <div className="mt-2 border-l-2 border-emerald-500/60 pl-3">
                          <p className="mb-1 text-xs wrap-anywhere text-muted-foreground">
                            Answered by {question.answeredBy}
                            {question.answeredAt ? (
                              <>
                                {" "}
                                <RelativeTime date={question.answeredAt} />
                              </>
                            ) : null}
                          </p>
                          <Markdown source={question.answer} />
                          <EditAnswer
                            itemKey={item.key}
                            number={question.number}
                            answer={question.answer}
                          />
                        </div>
                      ) : (
                        <p className="mt-2 text-xs wrap-anywhere text-muted-foreground">
                          Withdrawn by {question.withdrawnBy}:{" "}
                          {question.withdrawnReason}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              </CollapsibleContent>
            </Collapsible>
          ) : null}

          <Separator />
          <Section title="Activity">
            <Suspense fallback={<Skeleton className="h-24 w-full" />}>
              <Timeline itemKey={item.key} all={history === "all"} />
            </Suspense>
            <CommentBox itemKey={item.key} />
          </Section>
        </div>
      </div>
    </AttachmentProvider>
  );
}

function ItemSkeleton() {
  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6 px-3 py-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="flex flex-col gap-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-8 w-3/4" />
        <Skeleton className="h-40 w-full" />
      </div>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
