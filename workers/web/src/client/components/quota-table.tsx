import type { ReactNode } from "react";

export function QuotaTable({
  label,
  columns,
  children,
}: {
  label: string;
  columns: ReadonlyArray<string>;
  children: ReactNode;
}) {
  return (
    <div
      aria-label={label}
      role="region"
      tabIndex={0}
      className="max-w-full overflow-x-auto rounded-xl border border-starlight-gold/15 bg-starlight-abyss/75 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <table className="w-full text-left text-xs tabular-nums sm:text-sm">
        <thead className="bg-starlight-night/90 text-[11px] uppercase tracking-wider text-starlight-gold/80">
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className="px-3 py-2">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
