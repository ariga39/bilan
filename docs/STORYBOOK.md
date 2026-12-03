# Storybook dashboard preview

`pnpm storybook` previews the real dashboard without Cloudflare, D1, a local
Worker, or any live API credentials. Storybook is a development-only
dependency and is not imported by the production application entry point.

## Commands

From the repository root, after `pnpm install`:

```sh
pnpm storybook        # dev server at http://localhost:6006
pnpm build-storybook  # static build in workers/web/storybook-static/
```

The preview is fully offline after dependencies are installed. To inspect a
static build locally, serve the output directory with any static file server,
for example:

```sh
python -m http.server 6006 --directory workers/web/storybook-static
```

## Viewports

The Storybook toolbar provides two presets:

- **Desktop (1440 × 900)**
- **Mobile (390 × 844)**

The `Dashboard/Overview/Default` story starts at Desktop. The
`Dashboard/Overview/Mobile`, `Dashboard/Usage/Mobile` and `Dashboard/Quotas/Mobile` stories pin the Mobile
preset so they can be opened directly.

## Scenarios

Stories live in
[`workers/web/src/client/stories/Overview.stories.tsx`](../workers/web/src/client/stories/Overview.stories.tsx)
[`workers/web/src/client/stories/Usage.stories.tsx`](../workers/web/src/client/stories/Usage.stories.tsx)
and [`Quotas.stories.tsx`](../workers/web/src/client/stories/Quotas.stories.tsx)
(sharing [`story-router.tsx`](../workers/web/src/client/stories/story-router.tsx)).
Each story uses the actual TanStack Router route tree with memory history and a
request-scoped TanStack Query client. A synthetic `DashboardDataSource` supplies
the fixture data, so route search, loaders, navigation, refresh invalidation,
window and timezone controls behave like the application without D1 or a Worker.
Storybook pins `Date` so relative ages and the default month do not drift.

### Overview (`Dashboard/Overview`)

| Story                 | What it covers                                                              |
| --------------------- | --------------------------------------------------------------------------- |
| `Default`             | Five producers, two balances, quota windows, usage, and history             |
| `Mobile`              | Compact 390 × 844 overview layout                                           |
| `Multi-account & AGY` | Multiple ChatGPT & Google AI accounts, AGY steps, and on-demand collector   |
| `Stale`               | A stale OpenCode Go key and delayed sample                                  |
| `Failed attempt`      | A visible key whose latest attempt failed                                   |
| `Clock anomaly`       | A clock-anomaly warning on an otherwise current key                         |
| `Missing reset`       | Windows whose reset time is not reported                                    |
| `Funded provider`     | A balance with funded/credit values                                         |
| `Empty`               | Explicit empty states, never zero-filled metrics                            |
| `Loading`             | The pending dashboard state                                                 |
| `Error`               | The route error state for a failed read                                     |

### Usage (`Dashboard/Usage`)

| Story                  | What it covers                                                                    |
| ---------------------- | --------------------------------------------------------------------------------- |
| `Rolling 24h`          | Current-hour-inclusive 24h value/requests/tokens/cache trends plus 24h breakdown  |
| `Rolling 7d`           | Daily rolling trends and breakdown for the 7-day interval                         |
| `Rolling 30d`          | Daily rolling trends and breakdown for the 30-day interval                        |
| `Mobile`               | Compact 390 × 844 usage toolbar, trend cards, and breakdown                       |
| `AGY & unpriced`       | Codex + OpenCode Go + AGY step-only series alongside an unpriced model disclosure |
| `Sparse coverage`      | Partial and NULL token columns                                                    |
| `Approximate timezone` | The Asia/Kolkata non-whole-hour attribution notice                                |
| `Empty`                | A labelled rolling range with no rows                                             |

### Quotas (`Dashboard/Quotas`)

`Google` covers multiple accounts. `ChatGPT` includes a cycle with insufficient
samples for a weekly estimate. `OpenCode Go` shows key history and `Resets`
shows the independent event log. `Mobile` and `Empty` exercise the Google view.

### Fixtures

The fixtures in
[`workers/web/src/client/stories/fixtures.ts`](../workers/web/src/client/stories/fixtures.ts)
are synthetic and deterministic. They use the fixed clock
`2026-11-27T12:00:00Z`, synthetic accounts such as `primary`, `machine-a`, and
`key-fp-1`, and no production identifiers. The set intentionally includes
current samples, a delayed DeepSeek balance, a stale OpenCode Go key, a failed
producer, and a future-clock anomaly. The rolling range fixtures use the same fixed
clock to generate hour-bounded 24h points (with the current hour flagged) and
daily 7d/30d points, so interval switching, weighted cache rates, and empty
range states stay deterministic offline. The usage stories open the dedicated
`/usage/$window` route directly, and exercise the sparse/partial/unknown fixture, the
empty rolling window, and the Asia/Kolkata approximation note. The nine OpenCode Go
keys exercise the dashboard visibility rule: three recent keys are visible (one
just under seven days, one restored by a recent failed attempt) and six older
keys are omitted, including the exact seven-day boundary and a
future-anomalous timestamp.

## Add a scenario

1. Add a builder to `fixtures.ts` (or extend an existing one) that returns one
   of the schemas from `@bilan/shared/schemas`.
2. Add the scenario to `STORYBOOK_SCENARIOS` and, when it needs transformed
   data, `buildScenarioOverview` in
   `workers/web/src/client/stories/scenarios.ts`. Loading, empty, and failure
   behavior lives in `createDataSource` in `story-router.tsx`; extend that
   switch instead of adding a duplicate option list.
3. Export a story in the matching dashboard's `.stories.tsx` file:

   ```tsx
   export const PartialHistory: Story = {
     args: { scenario: "partial-history" },
   };
   ```

4. Match the data source inputs for each route. Usage takes the rolling window
   from the path. Quota history takes the platform source, range and selected
   window. Only the display timezone (`?tz=`) uses the page query string.

The Storybook Vite config intentionally excludes the Cloudflare/Start plugins
because the memory router and synthetic data source never call the Worker.
