import { Search, X } from "lucide-react";
import { startTransition, useState } from "react";

import Input from "~/components/input";
import cn from "~/utils/cn";

interface MachineSearchProps {
  initialQuery: string;
  onSearch: (query: string) => void;
}

export function MachineSearch({ initialQuery, onSearch }: MachineSearchProps) {
  const [query, setQuery] = useState(initialQuery);

  function search(value: string) {
    setQuery(value);
    startTransition(() => onSearch(value));
  }

  return (
    <div className="relative w-64 max-w-full">
      <Search className="text-faint pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2" />
      <Input
        className="[&_input]:pl-8"
        label="Search machines"
        labelHidden
        maxLength={100}
        onChange={search}
        placeholder="Search by name or IP"
        value={query}
      />
      {query && (
        <button
          aria-label="Clear search"
          className={cn(
            "absolute right-2 top-1/2 -translate-y-1/2",
            "p-1 rounded-full",
            "text-muted hover:text-muted",
            "hover:bg-hover",
          )}
          onClick={() => search("")}
          type="button"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
