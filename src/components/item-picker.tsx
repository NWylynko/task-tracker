"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { quickSearchAction } from "@/app/(app)/actions";
import { StatusIcon } from "@/components/item-meta";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { ItemStatus } from "@/lib/enums";

type Result = { key: string; title: string; status: ItemStatus };

/** Popover search for another ticket (parents, relations). */
export function ItemPicker({
  trigger,
  exclude = [],
  onPick,
  placeholder = "Search tickets by key or title…",
  footer,
}: {
  trigger: ReactNode;
  exclude?: string[];
  onPick: (key: string) => void;
  placeholder?: string;
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const latest = useRef(0);

  useEffect(() => {
    if (!open) return;
    const id = ++latest.current;
    const timer = setTimeout(() => {
      void quickSearchAction(query).then((result) => {
        if (id === latest.current && result.ok) setResults(result.value);
      });
    }, 120);
    return () => {
      clearTimeout(timer);
    };
  }, [query, open]);

  const visible = results.filter((result) => !exclude.includes(result.key));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={placeholder}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty>No tickets found.</CommandEmpty>
            {visible.length > 0 ? (
              <CommandGroup>
                {visible.map((result) => (
                  <CommandItem
                    key={result.key}
                    value={result.key}
                    onSelect={() => {
                      setOpen(false);
                      setQuery("");
                      onPick(result.key);
                    }}
                  >
                    <StatusIcon status={result.status} />
                    <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">
                      {result.key}
                    </span>
                    <span className="truncate">{result.title}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
          {footer}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
