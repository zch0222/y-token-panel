import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { TableHead } from "@/components/ui/table";
import type { SortOrder } from "@/lib/usage";
import { cn } from "@/lib/utils";

interface SortableTableHeadProps<T extends string> {
  label: string;
  sortKey: T;
  sort: T;
  order: SortOrder;
  onSort: (key: T, order: SortOrder) => void;
  defaultOrder?: SortOrder;
  className?: string;
  align?: "left" | "right";
  disabled?: boolean;
  title?: string;
}

export function SortableTableHead<T extends string>({
  label,
  sortKey,
  sort,
  order,
  onSort,
  defaultOrder = "desc",
  className,
  align = "left",
  disabled = false,
  title,
}: SortableTableHeadProps<T>) {
  const active = sort === sortKey;
  return (
    <TableHead
      aria-sort={active ? (order === "asc" ? "ascending" : "descending") : "none"}
      title={title}
      className={cn(
        "h-10 px-3 text-xs font-normal text-muted-foreground",
        align === "right" && "text-right",
        className,
      )}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={`${label} 排序`}
        title={disabled ? title : active ? `切换为${order === "asc" ? "降序" : "升序"}` : `按${label}排序`}
        onClick={() => onSort(sortKey, active ? (order === "asc" ? "desc" : "asc") : defaultOrder)}
        className={cn(
          "group/sort inline-flex min-h-8 items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
          align === "right" && "justify-end",
          active ? "font-medium text-primary" : "hover:text-foreground",
          disabled && "cursor-not-allowed opacity-60",
        )}
      >
        {label}
        {active ? (
          order === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />
        ) : (
          <ArrowUpDown className="size-3 opacity-40 transition-opacity group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100" />
        )}
      </button>
    </TableHead>
  );
}
