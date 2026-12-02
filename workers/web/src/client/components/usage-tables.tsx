import type { UsageBreakdownRow, UsageRangeWindow, UsageCounters } from "@bilan/shared";
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import type { ColumnDef, Row as TableRow } from "@tanstack/react-table";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  ChevronDown,
  ChevronRight,
  Layers,
} from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatNumber } from "@/lib/format";
import { sourceLabel, unitLabel } from "@/lib/usage";
import type {
  BreakdownGroup,
  BreakdownNode,
  NumberMode,
  TokenAggregate,
  UsageGroupFields,
} from "@/lib/usage-summary";
import {
  TOKEN_COLUMNS,
  aggregateTitle,
  buildBreakdownTree,
  formatCoverageTag,
  formatMetric,
  isAggregatePartial,
  meteredCaption,
  overallCoverageBasis,
} from "@/lib/usage-summary";
import { estimateLabel, estimateValue } from "@/lib/usage-value";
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
    { unit: unitLabel(group.unitKind).toLowerCase(), basis: overallCoverageBasis(group.source) },
  );
}

function EstimateCell({ estimate }: { estimate: ReturnType<typeof estimateValue> }) {
  if (estimate.usd === null) {
    return <span className="text-muted-foreground/60">NA</span>;
  }
  return <span className="font-medium text-starlight-star">{estimateLabel(estimate)}</span>;
}

export function TokenCell({
  aggregate,
  mode,
  unitKind = "request",
}: {
  aggregate: TokenAggregate;
  mode: NumberMode;
  unitKind?: string;
}) {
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
      title={aggregateTitle(aggregate, unitLabel(unitKind).toLowerCase())}
    >
      <span>{formatMetric(aggregate.value, mode)}</span>
      {isPartial ? (
        <span
          className="text-[10px] font-normal text-starlight-gold/80"
          aria-label={`${formatNumber(aggregate.counted)} of ${formatNumber(aggregate.units)} ${unitLabel(unitKind).toLowerCase()} metered`}
        >
          {formatCoverageTag(aggregate.counted, aggregate.units)}
        </span>
      ) : null}
    </span>
  );
}

type View = "Detail" | "By machine" | "By model";

function TreeLabel({ row, actor }: { row: TableRow<BreakdownNode>; actor: string }) {
  const node = row.original;
  const childDimension = node.subRows?.[0]?.dimension;
  const count = node.subRows?.length ?? 0;
  const noun = childDimension === "actor" ? actor.toLowerCase() : childDimension;
  const countLabel = count === 1 ? noun : noun === "identity" ? "identities" : `${noun}s`;
  return (
    <div className="flex items-center gap-1.5" style={{ paddingInlineStart: row.depth * 16 }}>
      {row.getCanExpand() ? (
        <button
          type="button"
          aria-label={`${row.getIsExpanded() ? "Collapse" : "Expand"} ${node.label}`}
          aria-expanded={row.getIsExpanded()}
          onClick={row.getToggleExpandedHandler()}
          className="inline-flex size-5 items-center justify-center rounded-md text-starlight-gold/80 transition-colors hover:bg-starlight-violet/20 hover:text-foreground"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 transition-transform duration-150",
              row.getIsExpanded() && "rotate-90",
            )}
          />
        </button>
      ) : (
        <span className="size-5 shrink-0" />
      )}
      <span
        className={cn(row.depth === 0 ? "font-medium text-starlight-mist" : "text-foreground/90")}
      >
        {node.label}
      </span>
      {node.effortBadge ? (
        <span className="rounded-full border border-starlight-violet/35 bg-starlight-violet/15 px-1.5 py-0 text-[10px] text-starlight-lilac">
          {node.effortBadge}
        </span>
      ) : null}
      {count > 0 ? (
        <span className="rounded-full border border-starlight-gold/15 bg-starlight-night/80 px-1.5 py-0 text-[10px] text-muted-foreground">
          {count} {countLabel}
        </span>
      ) : null}
    </div>
  );
}

function DetailTable({
  group,
  mode,
  view,
  hasEstimate,
  toolbarNote,
}: {
  group: BreakdownGroup;
  mode: NumberMode;
  view: View;
  hasEstimate: boolean;
  toolbarNote?: ReactNode;
}) {
  const tree = useMemo(
    () =>
      view === "Detail"
        ? []
        : buildBreakdownTree(group.rows, view === "By model" ? "model" : "actor"),
    [group.rows, view],
  );
  const actor = actorLabel(group.rows[0]?.actor_kind ?? "");
  const label = `Usage breakdown for ${sourceLabel(group.source, group.account)} · ${group.accountingBasis} · ${group.unitKind}`;
  const hasTokens = group.rows.some((row) => TOKEN_COLUMNS.some((col) => row[col.value] !== null));
  const tokenCols = hasTokens ? TOKEN_COLUMNS : [];
  const initialSort = hasTokens
    ? { id: "input_tokens", desc: true }
    : { id: "unit_count", desc: true };

  if (view === "Detail") {
    const columns: Array<ColumnDef<UsageBreakdownRow>> = [
      { accessorKey: "actor_id", header: actor },
      { accessorKey: "model", header: "Model" },
      { accessorKey: "effort", header: "Effort", accessorFn: (row) => row.effort || "—" },
      ...metricColumns<UsageBreakdownRow>(mode, tokenCols, group.unitKind),
      ...(hasEstimate
        ? [
            {
              id: "value",
              header: "Est. API value",
              accessorFn: (row: UsageBreakdownRow) => estimateValue([row]).usd ?? undefined,
              sortingFn: "basic" as const,
              sortUndefined: "last" as const,
              sortDescFirst: true,
              cell: ({ row }: { row: TableRow<UsageBreakdownRow> }) => (
                <EstimateCell estimate={estimateValue([row.original])} />
              ),
            },
          ]
        : []),
    ];
    return (
      <SortableUsageTable
        data={group.rows}
        columns={columns}
        label={label}
        initialSort={initialSort}
        toolbarNote={toolbarNote}
      />
    );
  }
  const columns: Array<ColumnDef<BreakdownNode>> = [
    {
      accessorKey: "label",
      header: view === "By model" ? `Model / ${actor}` : `${actor} / Model`,
      cell: ({ row }) => <TreeLabel row={row} actor={actor} />,
    },
    ...metricColumns<BreakdownNode>(mode, tokenCols, group.unitKind),
    ...(hasEstimate
      ? [
          {
            id: "value",
            header: "Est. API value",
            accessorFn: (row: BreakdownNode) => row.estimate.usd ?? undefined,
            sortingFn: "basic" as const,
            sortUndefined: "last" as const,
            sortDescFirst: true,
            cell: ({ row }: { row: TableRow<BreakdownNode> }) => (
              <EstimateCell estimate={row.original.estimate} />
            ),
          },
        ]
      : []),
  ];
  return (
    <SortableUsageTable
      data={tree}
      columns={columns}
      label={label}
      initialSort={initialSort}
      getSubRows={(row) => row.subRows}
      getRowId={(row) => row.id}
      toolbarNote={toolbarNote}
    />
  );
}

export function metricColumns<Row extends UsageCounters>(
  mode: NumberMode,
  tokens: typeof TOKEN_COLUMNS,
  unitKind: string,
): Array<ColumnDef<Row>> {
  return [
    {
      accessorKey: "unit_count",
      header: unitLabel(unitKind),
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
          unitKind={unitKind}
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
  getSubRows,
  getRowId,
  toolbarNote,
}: {
  data: Array<Row>;
  columns: Array<ColumnDef<Row>>;
  initialSort: { id: string; desc: boolean };
  label: string;
  getSubRows?: (row: Row) => Array<Row> | undefined;
  getRowId?: (row: Row) => string;
  toolbarNote?: ReactNode;
}) {
  // oxlint-disable-next-line react/incompatible-library -- Consume the table instance directly in this render.
  const table = useReactTable({
    columns,
    data,
    ...(getSubRows && {
      getSubRows,
      getExpandedRowModel: getExpandedRowModel(),
      autoResetExpanded: false,
    }),
    ...(getRowId && { getRowId }),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    initialState: { sorting: [initialSort] },
    enableSortingRemoval: false,
    enableMultiSort: false,
    autoResetPageIndex: false,
  });
  const showToolbar = Boolean(getSubRows || toolbarNote);
  return (
    <div className="max-w-full overflow-x-auto rounded-xl border border-starlight-gold/15 bg-starlight-abyss/75">
      <table
        className="w-full whitespace-nowrap text-right text-xs tabular-nums sm:text-sm"
        aria-label={label}
      >
        {showToolbar ? (
          <caption className="caption-top border-b border-starlight-gold/12 bg-starlight-night/60 px-3 py-1.5 text-left">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 text-[11px] text-muted-foreground">{toolbarNote}</div>
              {getSubRows ? (
                <button
                  type="button"
                  className="ml-auto rounded-full border border-starlight-gold/20 bg-starlight-abyss/75 px-2.5 py-0.5 text-[11px] text-starlight-lilac transition-colors hover:border-starlight-gold/40 hover:text-foreground"
                  onClick={() => table.toggleAllRowsExpanded(!table.getIsSomeRowsExpanded())}
                >
                  {table.getIsSomeRowsExpanded() ? "Collapse all" : "Expand all"}
                </button>
              ) : null}
            </div>
          </caption>
        ) : null}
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
                      className="inline-flex items-center gap-1 py-0.5 uppercase transition-colors hover:text-foreground"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      <Icon
                        aria-hidden="true"
                        className={cn("size-3", sorted ? "text-starlight-rose" : "opacity-55")}
                      />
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
              className={cn(
                "border-t border-starlight-gold/10 transition-colors hover:bg-starlight-violet/10",
                row.depth > 0 && "bg-starlight-night/40",
              )}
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
  const [view, setView] = useState<View>("By machine");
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
            className="inline-flex h-8 items-center rounded-full border border-starlight-gold/30 bg-starlight-night/90 p-0.5 text-xs"
          >
            {(["By machine", "By model", "Detail"] as const).map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={view === option}
                onClick={() => setView(option)}
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  view === option
                    ? "bg-gradient-to-r from-starlight-rose to-starlight-violet font-medium text-white shadow-[0_0_12px_rgba(244,114,182,0.45)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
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
              const estimate = estimateValue(group.rows);
              const hasTokens = group.input.value !== null || group.output.value !== null;
              const unpricedNote =
                estimate.usd !== null && estimate.missing.length > 0 ? (
                  <span className="break-words text-amber-200/85">
                    Unpriced: {estimate.missing.join(", ")}
                  </span>
                ) : undefined;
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
                          {sourceLabel(group.source, group.account)}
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
                        {estimate.usd !== null ? (
                          <span className="rounded-full border border-starlight-gold/30 bg-starlight-gold/10 px-2.5 py-0.5 font-medium text-starlight-star tabular-nums">
                            Est. API value {estimateLabel(estimate)}
                          </span>
                        ) : null}
                        <span
                          className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/80 px-2.5 py-0.5"
                          title={formatNumber(group.requests)}
                        >
                          <strong className="font-semibold text-starlight-mist tabular-nums">
                            {formatMetric(group.requests, mode)}
                          </strong>{" "}
                          {group.unitKind === "step" ? "steps" : "req"}
                        </span>
                        {hasTokens ? (
                          <>
                            <span className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/80 px-2.5 py-0.5">
                              In{" "}
                              <strong className="font-medium text-starlight-parchment">
                                <TokenCell
                                  aggregate={group.input}
                                  unitKind={group.unitKind}
                                  mode={mode}
                                />
                              </strong>
                            </span>
                            <span className="rounded-full border border-starlight-gold/15 bg-starlight-abyss/80 px-2.5 py-0.5">
                              Out{" "}
                              <strong className="font-medium text-starlight-blush">
                                <TokenCell
                                  aggregate={group.output}
                                  unitKind={group.unitKind}
                                  mode={mode}
                                />
                              </strong>
                            </span>
                          </>
                        ) : null}
                      </div>
                    </summary>
                    <div className="border-t border-starlight-gold/12 px-3.5 pt-3 pb-3.5">
                      <DetailTable
                        key={view}
                        group={group}
                        mode={mode}
                        view={view}
                        hasEstimate={estimate.usd !== null}
                        toolbarNote={unpricedNote}
                      />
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
