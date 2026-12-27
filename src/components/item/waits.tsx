"use client";

import { XIcon } from "lucide-react";
import { useState } from "react";
import { updateItemAction } from "@/app/(app)/actions";
import { Row } from "@/components/item/properties";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAction } from "@/lib/use-action";

/** TT-93: the day an owner's ticket can be done from, and what it waits for. */
export function OwnerWaits({
  itemKey,
  readyOn,
  waitingFor,
}: {
  itemKey: string;
  readyOn: string | null;
  waitingFor: string | null;
}) {
  const { pending, run } = useAction();
  const [day, setDay] = useState(readyOn ?? "");
  const [text, setText] = useState(waitingFor ?? "");
  const edited = {
    readyOn: day || null,
    waitingFor: text.trim() || null,
  };
  const changed =
    edited.readyOn !== readyOn || edited.waitingFor !== waitingFor;
  const save = (fields: Partial<typeof edited>) =>
    void run(() => updateItemAction({ key: itemKey, ...fields }));

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save(edited);
      }}
    >
      <Row label="Not before">
        <div className="flex items-center gap-1">
          <Input
            type="date"
            aria-label="Not before"
            value={day}
            disabled={pending}
            onChange={(event) => {
              setDay(event.target.value);
            }}
          />
          {readyOn === null ? null : (
            <ClearButton
              label="Clear the date"
              disabled={pending}
              onClick={() => {
                save({ readyOn: null });
              }}
            />
          )}
        </div>
      </Row>
      <Row label="Waits for">
        <div className="flex items-center gap-1">
          <Input
            aria-label="Waits for"
            placeholder="Nothing"
            maxLength={300}
            value={text}
            disabled={pending}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
          {waitingFor === null ? null : (
            <ClearButton
              label="Clear what it waits for"
              disabled={pending}
              onClick={() => {
                save({ waitingFor: null });
              }}
            />
          )}
        </div>
      </Row>
      {changed ? (
        <Button type="submit" size="sm" disabled={pending}>
          Save
        </Button>
      ) : null}
    </form>
  );
}

/** TT-91: what an agent's ticket waits for. Agents write it. */
export function AgentWaits({
  itemKey,
  waitingFor,
}: {
  itemKey: string;
  waitingFor: string;
}) {
  const { pending, run } = useAction();
  return (
    <Row label="Waits for">
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 wrap-anywhere">{waitingFor}</span>
        <ClearButton
          label="Clear what it waits for"
          disabled={pending}
          onClick={() =>
            void run(() => updateItemAction({ key: itemKey, waitingFor: null }))
          }
        />
      </div>
    </Row>
  );
}

function ClearButton({
  label,
  ...props
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="shrink-0"
      aria-label={label}
      {...props}
    >
      <XIcon className="size-4" />
    </Button>
  );
}
