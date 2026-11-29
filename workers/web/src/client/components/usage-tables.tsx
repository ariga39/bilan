import type { UsageBreakdownRow, UsageRangeWindow, UsageCounters } from "@bilan/shared";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown, ChevronDown, Layers } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatNumber } from "@/lib/format";
import { sourceLabel } from "@/lib/usage";
import type {
  BreakdownGroup,
  NumberMode,
  TokenAggregate,
  UsageGroupFields,
} from "@/lib/usage-summary";
import {
  TOKEN_COLUMNS,
  aggregateTitle,
  aggregateToken,
  formatCoverageTag,
  formatMetric,
  isAggregatePartial,
  meteredCaption,
  overallCoverageBasis,
} from "@/lib/usage-summary";
import { cn } from "@/lib/utils";

export function sourceAccent(source: string) {
  if (source === "codex") {
    return {
      dot: "bg-starlight-blush shadow-[0_0_8px_rgba(244,114,182,0.75)]",
      title: "text-starlight-codex",
      accentLine: "from-starlight-rose/60 via-starlight-violet/45 to-transparent",
    };
  }
  if (source === "opencode") {
    return {
      dot: "bg-starlight-amber shadow-[0_0_8px_rgba(252,211,77,0.75)]",
      title: "text-starlight-opencode",
      accentLine: "from-starlight-amber/60 via-starlight-opencode/45 to-transparent",
    };
  }
  return {
    dot: "bg-starlight-arcane shadow-[0_0_8px_rgba(192,132,252,0.75)]",
    title: "text-starlight-lilac",
    accentLine: "from-starlight-arcane/60 via-starlight-violet/40 to-transparent",
  };
}

function actorLabel(actorKind: string): string {
  if (actorKind === "identity") {
    return "Identity";
  }
  if (actorKind === "machine") {
    return "Machine";
  }
  return actorKind || "Actor";
}

function groupMeteredCaption(group: UsageGroupFields) {
  return meteredCaption(
    group.requests,
    group.gaps,
    [group.input, group.cached, group.output, group.reasoning],
    { basis: overallCoverageBasis(group.source) },
  );
}

export function TokenCell({ aggregate, mode }: { aggregate: TokenAggregate; mode: NumberMode }) {
  if (aggregate.value === null) {
    return (
      <span className="text-muted-foreground/70" title="Not reported" aria-label="Not reported">
        —
      </span>
    );
  }
  const isPartial = isAggregatePartial(aggregate);
  return (
    <span
      className="inline-flex max-w-full flex-wrap items-baseline gap-x-1 tabular-nums"
      title={aggregateTitle(aggregate)}
    >
      <span>{formatMetric(aggregate.value, mode)}</span>
      {isPartial ? (
        <span
          className="text-[10px] font-normal text-starlight-gold/80"
          aria-label={`${formatNumber(aggregate.counted)} of ${formatNumber(aggregate.units)} requests metered`}
        >
          {formatCoverageTag(aggregate.counted, aggregate.units)}
        </span>
      ) : null}
    </span>
  );
}

type View = "Detail" | "By machine" | "By model";
type TableRow = UsageCounters & Pick<UsageBreakdownRow, "actor_id" | "model" | "effort">;

function groupedRows(rows: Array<UsageBreakdownRow>, view: View): Array<TableRow> {
  if (view === "Detail") {
    return rows;
  }
  const buckets = new Map<string, [UsageBreakdownRow, ...Array<UsageBreakdownRow>]>();
  for (const row of rows) {
    const key = view === "By model" ? row.model : JSON.stringify([row.actor_kind, row.actor_id]);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(row);
    } else {
      buckets.set(key, [row]);
    }
  }
  return Array.from(buckets.values(), (bucket) => {
    const total: TableRow = { ...bucket[0], unit_count: 0, coverage_gaps: 0 };
    for (const row of bucket) {
      total.unit_count += row.unit_count;
      total.coverage_gaps += row.coverage_gaps;
    }
    for (const column of TOKEN_COLUMNS) {
      const metric = aggregateToken(bucket, column.value, column.counted);
      total[column.value] = metric.value;
      total[column.counted] = metric.counted;
    }
    return total;
  });
}

function DetailTable({
  group,
  mode,
  view,
}: {
  group: BreakdownGroup;
  mode: NumberMode;
  view: View;
}) {
  const data = useMemo(() => groupedRows(group.rows, view), [group.rows, view]);
  const columns: Array<ColumnDef<TableRow>> = [
    ...(view === "By model"
      ? []
      : [{ accessorKey: "actor_id", header: actorLabel(group.rows[0]?.actor_kind ?? "") }]),
    ...(view === "By machine" ? [] : [{ accessorKey: "model", header: "Model" }]),
    ...(view === "Detail"
      ? [
          {
            accessorKey: "effort",
            header: "Effort",
            accessorFn: (row: TableRow) => row.effort || "—",
          },
        ]
      : []),
    ...metricColumns<TableRow>(mode, TOKEN_COLUMNS),
  ];
  return (
    <SortableUsageTable
      data={data}
      columns={columns}
      initialSort={{ id: "input_tokens", desc: true }}
      label={`Usage breakdown for ${sourceLabel(group.source)} · ${group.accountingBasis} · ${group.unitKind}`}
    />
  );
}

export function metricColumns<Row extends UsageCounters>(
  mode: NumberMode,
  tokens: typeof TOKEN_COLUMNS,
): Array<ColumnDef<Row>> {
  return [
    {
      accessorKey: "unit_count",
      header: "Requests",
      cell: ({ row }) => (
        <span title={formatNumber(row.original.unit_count)}>
          {formatMetric(row.original.unit_count, mode)}
        </span>
      ),
    },
    ...tokens.map((column): ColumnDef<Row> => ({
      id: column.value,
      header: column.label,
      accessorFn: (row) => row[column.value] ?? undefined,
      sortingFn: "basic",
      sortUndefined: "last",
      sortDescFirst: true,
      cell: ({ row: { original } }) => (
        <TokenCell
          aggregate={{
            value: original[column.value],
            counted: original[column.counted],
            units: original.unit_count,
          }}
          mode={mode}
        />
      ),
    })),
  ];
}

export function SortableUsageTable<Row>({
  data,
  columns,
  initialSort,
  label,
}: {
  data: Array<Row>;
  columns: Array<ColumnDef<Row>>;
  initialSort: { id: string; desc: boolean };
  label: string;
}) {
  // oxlint-disable-next-line react/incompatible-library -- Consume the table instance directly in this render.
  const table = useReactTable({
    columns,
    data,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    initialState: { sorting: [initialSort] },
    enableSortingRemoval: false,
    enableMultiSort: false,
    autoResetPageIndex: false,
  });
  return (
    <div className="max-w-full overflow-x-auto rounded-xl border border-starlight-gold/15 bg-starlight-abyss/75">
      <table
        className="w-full whitespace-nowrap text-right text-xs tabular-nums sm:text-sm"
        aria-label={label}
      >
        <thead className="bg-starlight-night/90 text-[11px] tracking-wider text-starlight-gold/80">
          {table.getHeaderGroups().map((headers) => (
            <tr key={headers.id}>
              {headers.headers.map((header) => {
                const sorted = header.column.getIsSorted();
                const Icon =
                  sorted === "desc" ? ArrowDown : sorted === "asc" ? ArrowUp : ChevronsUpDown;
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={
                      sorted ? (sorted === "desc" ? "descending" : "ascending") : undefined
                    }
                    className="px-3 py-2 first:text-left"
                  >
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 py-1 uppercase hover:text-foreground"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      <Icon aria-hidden="true" className="size-3" />
                    </button>
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr
              key={row.id}
              className="border-t border-starlight-gold/10 hover:bg-starlight-violet/10"
            >
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id} className="px-3 py-2 first:text-left first:font-medium">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RollingBreakdown({
  groups,
  window,
  mode,
}: {
  groups: ReadonlyArray<BreakdownGroup>;
  window: UsageRangeWindow;
  mode: NumberMode;
}) {
  const [view, setView] = useState<View>("Detail");
  return (
    <Card className="min-w-0 gap-3 py-4">
      <CardHeader className="px-4 pb-0">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <CardTitle
            style={{ fontFamily: "var(--font-display)" }}
            className="flex items-center gap-2 text-sm tracking-[0.1em] text-starlight-parchment sm:text-base"
          >
            <span className="flex size-6 items-center justify-center rounded-full border border-violet-300/40 bg-violet-400/15 text-violet-200">
              <Layers className="size-3.5" aria-hidden="true" />
            </span>
            Rolling breakdown · {window}
          </CardTitle>

          <div
            role="group"
            aria-label="Breakdown view"
            className="inline-flex rounded-full border border-starlight-gold/30 bg-starlight-night/90 p-0.5"
          >
            {(["Detail", "By machine", "By model"] as const).map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className="rounded-full px-3 py-1 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-starlight-violet/25 aria-pressed:text-foreground"
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="px-4">
        {groups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-starlight-gold/20 bg-starlight-abyss/60 px-4 py-8 text-center">
            <p className="font-medium text-starlight-parchment">No token usage for this range</p>
          </div>
        ) : (
          <div className="space-y-3" role="group" aria-label="Rolling breakdown summary">
            {groups.map((group) => {
              const metered = groupMeteredCaption(group);
              const accent = sourceAccent(group.source);
              return (
                <div
                  key={group.key}
                  className="relative min-w-0 overflow-hidden rounded-xl border border-starlight-gold/18 bg-starlight-void/80"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute inset-x-4 top-0 h-[2px] bg-gradient-to-r",
                      accent.accentLine,
                    )}
                  />
                  <details open className="group">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3.5 py-3 transition-colors hover:bg-starlight-violet/10 [&::-webkit-details-marker]:hidden">
                      <div
                        className="flex min-w-0 items-center gap-2"
                        title={`${group.accountingBasis} · ${group.unitKind}`}
                      >
                        <ChevronDown
                          aria-hidden="true"
                          className="size-4 shrink-0 text-starlight-gold/75 transition-transform duration-200 group-open:rotate-180"
                        />
                        <span
                          aria-hidden="true"
                          className={cn("size-2 shrink-0 rounded-full", accent.dot)}
                        />
                        <span
                          style={{ fontFamily: "var(--font-display)" }}
                          className={cn("text-sm font-semibold tracking-wide", accent.title)}
                        >
                          {sourceLabel(group.source)}
                        </span>
                        {metered ? (
                          <span
                            className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/70 px-2 py-0.5 text-[10px] text-starlight-violet-muted"
                            title={metered.title}
                          >
                            {metered.text}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/80 px-2.5 py-0.5"
                          title={formatNumber(group.requests)}
                        >
                          <strong className="font-semibold text-starlight-mist tabular-nums">
                            {formatMetric(group.requests, mode)}
                          </strong>{" "}
                          req
                        </span>
                        <span className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/80 px-2.5 py-0.5">
                          In{" "}
                          <strong className="font-medium text-starlight-parchment">
                            <TokenCell aggregate={group.input} mode={mode} />
                          </strong>
                        </span>
                        <span className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/80 px-2.5 py-0.5">
                          Out{" "}
                          <strong className="font-medium text-starlight-blush">
                            <TokenCell aggregate={group.output} mode={mode} />
                          </strong>
                        </span>
                      </div>
                    </summary>
                    <div className="border-t border-starlight-gold/12 px-3.5 pt-3 pb-3.5">
                      <DetailTable key={view} group={group} mode={mode} view={view} />
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
