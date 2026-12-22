# 6 · Angular

## Standalone vs NgModule

- **Standalone (preferred for new leaf components)**: dialogs, panels,
  widgets, lazy-loaded routes. Declare all deps in the component's `imports`.
- **NgModules**: feature modules grouping many components; shared modules;
  existing module-declared components (don't migrate for its own sake).
- Module-declared components must say `standalone: false` **explicitly**
  (Angular 21 defaults to standalone). Never mix within one component. Follow
  the pattern already used in the package you're editing.

## Modern syntax (required for new code)

- `@if` / `@for` / `@switch` — not `*ngIf`/`*ngFor` (deprecated direction,
  and `@for` is dramatically faster).
- `inject()` over constructor DI for new components.
- `@Input()`s that need reactive behavior use the **getter/setter pattern**
  (precise change detection), not `ngOnChanges`.
- `ExpressionChangedAfterItHasBeenCheckedError`: inject `ChangeDetectorRef`,
  `cdr.detectChanges()` after programmatic view changes; prefer
  `Promise.resolve().then()` over `setTimeout` for microtask timing.

## MJ component conventions

- UI controls come from **`@memberjunction/ng-ui-components`** (`mjButton`,
  `mj-dialog`, `mj-dropdown`, `mj-switch`, …) — not Kendo/PrimeNG/Material.
  Grids: AG Grid. Splitters: `angular-split`. Icons: Font Awesome.
- Loading states: **`<mj-loading>`** (from `@memberjunction/ng-shared-generic`)
  — never a custom spinner.
- Dialog buttons: **confirm/submit LEFT, cancel RIGHT** (MJ convention).
- Any `BaseResourceComponent` subclass MUST call `this.NotifyLoadComplete()`
  when its initial load finishes — or the app loading screen hangs forever on
  direct-URL navigation. (`BaseDashboard` handles it for you.)

## Data loading, engines & impersonation safety in Angular

Follow the 5-Rule Performance Standard ([`04-performance.md`](04-performance.md)):

- **Hydrate reference/taxonomy metadata from `BaseEngine`**, not `RunView` per widget mount:
  ```typescript
  await SampleAppEngineBase.Instance.Config(false, undefined, this.ProviderToUse);
  ```
- **Batch independent panel/dashboard queries into ONE `rv.RunViews([...])` call**
  with `ResultType: 'simple'` and narrow `Fields` — never `Promise.all([rv.RunView(...), ...])`:
  ```typescript
  const rv = RunView.FromMetadataProvider(this.ProviderToUse);
  const [summaryRes, activityRes] = await rv.RunViews([
      {
          EntityName: 'Sample App: Items',
          ExtraFilter: `Status = 'Active'`,
          Fields: ['ID', 'Name', 'StatusID'],
          ResultType: 'simple',
      },
      {
          EntityName: 'Sample App: Activity',
          OrderBy: '__mj_CreatedAt DESC',
          Fields: ['ID', 'Summary', '__mj_CreatedAt'],
          MaxRows: 25,
          ResultType: 'simple',
      },
  ]);
  ```
- **Always thread `this.ProviderToUse` (or `@Input() Provider`)** into `RunView.FromMetadataProvider(...)`
  and `Engine.Instance.Config(...)` so multi-provider hosts and user-impersonation sessions stay isolated.
  Never enable `CacheLocal: true` on RLS-filtered entities.

## Custom entity forms

To override a generated form, **extend the generated form class** (not
`BaseFormComponent` directly) and register with
`@RegisterClass(BaseFormComponent, '<Entity Name>')` — the import dependency
guarantees your registration lands after (and thus outranks) the generated
one. Wrap form content in `<mj-record-form-container>`, not a raw
`<mj-form-toolbar>` (the container owns the History/Tags/List panels).

## L0→L4 UI Layering & Desktop/Electron Compatibility

Every MJ Open App must work identically in MJ Explorer on the web and inside the unified MJ Desktop/Electron shell. This repository enforces UI layering through [`.mj-standards.json`](../../.mj-standards.json) (`pnpm run mj:standards` / `mj standards check`) and a mandatory `"mjUILayer"` field in every `packages/*/package.json`.

### Layer boundaries (L0 → L4)

| Layer | `mjUILayer` | Package pattern | Rules |
|---|---|---|---|
| **L0 — Runtime** | `"runtime"` | `*-entities`, `*-core-entities-server`, `*-actions`, `*-server` | Pure TypeScript only — **zero** `@angular/*` imports or dependencies. |
| **L1 — Presentational** | `"widgets"` | `*-ng-widgets` | Props in (`@Input()`), events out (`@Output()`), zero data access. |
| **L2 — Composite** | `"widgets"` | `*-ng-widgets` | Framework-clean Angular. May read/write data **only** through `this.ProviderToUse` (`BaseAngularComponent`); emits `Before*`/`After*` or `*Requested` intent events. **Zero** `@angular/router`, `@memberjunction/ng-shared`, or `@memberjunction/ng-explorer-*` imports or dependencies. |
| **L3 — Explorer surface** | `"surface"` | `*-ng` | Thin `BaseResourceComponent` / `BaseDashboard` / `BaseFormComponent` shells. Navigate **exclusively** via `NavigationService` (never `Router.navigate`, `ActivatedRoute`, or `window.location.href`), always call `this.NotifyLoadComplete()`, and round-trip tab state via query params (`GetQueryParams()` / `OnQueryParamsChanged()`). |
| **L4 — Host shell** | `"shell"` | MJ Explorer Web & Desktop/Electron | Host-owned navigation and chrome. Open Apps never declare `"shell"` and never import Electron APIs directly. |

### Desktop & Electron shell compatibility

- **User preferences via `UserInfoEngine`:** Persist user preferences through `UserInfoEngine.Instance` (`MJ: User Settings`) — never `localStorage` or `sessionStorage`.
- **External links & printable reports:** Open external links with `window.open(url, '_blank', 'noopener,noreferrer')` so both web browsers and the Desktop/Electron shell route them cleanly to the user's OS browser. **Never** open blank popups via `window.open('', '_blank')` (which breaks in Electron's controlled window policy) — render printable reports inside a hidden `<iframe srcdoc>` and print from that frame.
- **Custom top-region shell layouts:** When an app customizes Explorer's header via `GetShellLayout()` / `TopRegionType`, pad the region with `var(--mj-desktop-titlebar-inset-left, 0px)` and `var(--mj-desktop-titlebar-inset-right, 0px)` and apply `.mj-desktop-drag-region` to non-interactive bar areas (keeping buttons/inputs clickable) so native macOS/Windows titlebar controls never overlap app chrome.
- **Progressive desktop enhancement (zero Electron imports):** Feature-detect desktop host capabilities exclusively via `DesktopBridgeService` / `DesktopShellIntegrationService` (`IsDesktopHost`) — **never** import `electron`, `ipcRenderer`, or `window.require` in an Open App. Every feature must gracefully degrade on the web.
- **Untrusted iframes stay opaque-origin:** Always isolate untrusted HTML/preview content in `<iframe sandbox="allow-scripts">` (opaque origin — never add `allow-same-origin` alongside `allow-scripts` for untrusted content).

## Design tokens — no hardcoded colors

Every color in component CSS uses a semantic `--mj-*` token (`--mj-text-primary`,
`--mj-bg-surface`, `--mj-border-default`, `--mj-brand-primary`,
`--mj-status-error`, …). Hardcoded hex breaks dark mode and white-labeling.
Translucent variants via `color-mix(in srgb, var(--mj-brand-primary) 10%, transparent)`.
Never use primitive tokens (`--mj-color-neutral-*`) in components — they don't
adapt to dark mode. Acceptable hardcoded exceptions: SVG data URIs, code-editor
backgrounds, categorical chart palettes, `rgba(255,255,255,x)` overlays,
`var(…, fallback)` fallbacks. The full token table lives in [MJ's `CLAUDE.md`](https://github.com/MemberJunction/MJ/blob/next/CLAUDE.md)
and its `_tokens.scss`; the reasoning is in [`guides/APP_COLOR_ARCHITECTURE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/APP_COLOR_ARCHITECTURE.md).


## MJ's deep-dive guides

- [`guides/FORMS_ARCHITECTURE_GUIDE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/FORMS_ARCHITECTURE_GUIDE.md) — how generated entity forms are structured, and where custom panels plug in
- [`guides/UI_LAYERING_GUIDE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/UI_LAYERING_GUIDE.md) — which layer a component belongs in
- [`guides/NAVIGATION_AND_ROUTING_GUIDE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/NAVIGATION_AND_ROUTING_GUIDE.md) — Explorer navigation, tabs and routes
- [`guides/DASHBOARD_BEST_PRACTICES.md`](https://github.com/MemberJunction/MJ/blob/next/guides/DASHBOARD_BEST_PRACTICES.md) — dashboards, including the load-complete lifecycle
- [`guides/APP_COLOR_ARCHITECTURE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/APP_COLOR_ARCHITECTURE.md) — the color/token system behind the no-hardcoded-colors rule
- [`guides/LAZY_LOADING_GUIDE.md`](https://github.com/MemberJunction/MJ/blob/next/guides/LAZY_LOADING_GUIDE.md) — lazy-loaded components and routes

Getting a component to actually appear in Explorer is a separate chain, documented here:
[`../template-docs/explorer-visibility.md`](../template-docs/explorer-visibility.md).
